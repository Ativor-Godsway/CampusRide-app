import type { PrismaClient, Ride, RidePassenger } from "@prisma/client";
import {
  CLIENT_FEATURES_HEADER,
  DRIVER_EVENTS,
  NEXT_TRIP_ACCEPTED_VIA,
  NEXT_TRIP_FEATURE,
  NEXT_TRIP_MAX_QUEUE_MINUTES,
  firstName,
  hasClientFeature,
  nextTripEstimate,
  nextTripOfferLine,
  splitFare,
  type LatLngPoint,
  type MovingRoute,
  type NextTripChange,
  type NextTripOffer,
  type NextTripState,
  type QueuedNextTrip,
  type RiderNextTripDriver,
} from "@rida/shared";
import { config } from "../../config";
import { logger } from "../../lib/logger";
import { emitBoardChanged, emitOfferClosed, emitRequestsChanged, emitRideEvent, emitToDrivers } from "../../realtime/rideSocket";
import { requestPlaceNames } from "../../routes/ridePins";
import { isPushEnabled, sendPush } from "../push/pushService";
import { noteRequestClosed } from "../admin/liveRequests";
import { recordOfferAnswer, recordOffers } from "../stats/rideOffers";
import { liveDriverWhere, liveSince } from "../zones/driverLiveness";
import { getZoneMap } from "../zones/zoneCache";
import { announceClaim } from "./driverActionEvents";
import { broadcastRide, claimIfOpen, dispatchPlan, reofferToDriver } from "./dispatch";
import { requestFare } from "./fares";
import { routeOf } from "./movingFirst";
import { driverPoint, openRequestWhere, type RequestRow } from "./requestFit";
import { noteSearchOfferedTo } from "./searchProgress";
import { pushSearchStatus } from "./searchStatus";
import { nextTripEnabled, searchWindowMs } from "./searchWindow";
import { ACTIVE_DRIVER_STATUSES } from "./stateMachine";
import { inHeadStart, notInHeadStartWhere } from "./movingHeadStart";

/**
 * Next trip offers (2026-12-01; rules and wording: @rida/shared rides/nextTrip.ts).
 *
 * For when nobody is free. broadcastRide runs dispatch as before; when the
 * plan reaches no FREE driver (nobody live with no trip, nearby or on
 * campus) and no moving car has its head start, the request is offered to
 * EVERY eligible busy driver at once (2026-12-02; it used to be one at a
 * time, closest first), alongside any Shared car it fits, which already has
 * it as a normal offer. One round: they all have the usual offer seconds
 * (DRIVER_OFFER_SECONDS) and the first to accept wins; the others' pop-ups
 * close. A decline takes only that driver out; when nobody in the round is
 * left, or the round runs out, the busy drivers not yet offered it (one who
 * started a trip since, say) get the next round. Meanwhile the request stays
 * on the board and in free drivers' lists as usual, so a driver who comes
 * free can still take it.
 *
 * Accepted, it is queued (Ride.nextTripDriverId): still REQUESTED with no
 * driver, so the rider can cancel for free, but hidden from everyone else
 * and never timed out. When the driver's current trip ends (reofferToDriver
 * runs on every trip end: completed, cancelled, ended early) it is claimed
 * for them with acceptedVia "next_trip" and their app opens its pickup.
 *
 * Who is offered one: live, approved drivers on a trip whose app shows next
 * trips (features header), who haven't declined this request, haven't got a
 * next trip queued, aren't looking at another next-trip offer (the app shows
 * one at a time) and weren't just offered it as a Shared car it fits. A
 * driver with one queued gets no new riders added and no further offers.
 *
 * The round's drivers are kept in memory (Ride.nextTripOfferUntil marks a
 * round as open; Ride.nextTripOfferDriverId, from the one-at-a-time days, is
 * no longer written). A restart forgets an open round: the drivers' apps
 * refetch and close the pop-up, and the sweep offers it again once the
 * round's time is up.
 *
 * The admin switch (Settings → Dispatch) stops new offers at once; trips
 * already queued still start, and the sweep still looks after them.
 */

const offerMs = () => config.driverOfferSeconds * 1000;
const MAX_QUEUE_MS = NEXT_TRIP_MAX_QUEUE_MINUTES * 60_000;

/** Drivers already offered this request as a next trip in this search (memory; a restart forgets, harmlessly). */
const tried = new Map<string, Set<string>>();

/** An open round of next-trip offers for one request: who has it on screen (with their pickup estimate) and until when. */
interface Round {
  until: number;
  drivers: Map<string, number>;
  timer: ReturnType<typeof setTimeout> | null;
}
const rounds = new Map<string, Round>();

/** The busy drivers this request's open next-trip round is on screen for (none when no round is open). */
export function nextTripOfferedTo(rideId: string): string[] {
  return [...(rounds.get(rideId)?.drivers.keys() ?? [])];
}

/** Whether this driver has this request open as a next-trip offer. */
export function hasNextTripOffer(rideId: string, driverUserId: string): boolean {
  return rounds.get(rideId)?.drivers.has(driverUserId) ?? false;
}

/** The request whose next-trip offer this driver has on screen, if any. */
function openOfferOf(driverUserId: string, now: number): { rideId: string; until: number; minutes: number } | null {
  for (const [rideId, round] of rounds) {
    const minutes = round.drivers.get(driverUserId);
    if (minutes !== undefined && round.until > now) return { rideId, until: round.until, minutes };
  }
  return null;
}

/** Ends a round in memory (its timer too). The drivers it was still open for. */
function endRound(rideId: string): string[] {
  const round = rounds.get(rideId);
  if (!round) return [];
  if (round.timer) clearTimeout(round.timer);
  rounds.delete(rideId);
  return [...round.drivers.keys()];
}

// ─── The driver's app can show a next trip ──────────────────────────────────

const appDrivers = new Set<string>();

/** Remembers drivers whose app sends the next-trip feature (memory: every request re-marks them). */
export function installNextTripAppMarker(app: import("fastify").FastifyInstance): void {
  app.addHook("preHandler", async (request) => {
    const user = request.user;
    if (user?.role !== "DRIVER" || appDrivers.has(user.userId)) return;
    if (hasClientFeature(request.headers[CLIENT_FEATURES_HEADER], NEXT_TRIP_FEATURE)) appDrivers.add(user.userId);
  });
}

/** Tests only. */
export function markNextTripAppForTests(driverUserId: string): void {
  appDrivers.add(driverUserId);
}

/** Tests only. */
export function resetNextTripForTests(): void {
  appDrivers.clear();
  tried.clear();
  for (const id of [...rounds.keys()]) endRound(id);
}

// ─── Reading ────────────────────────────────────────────────────────────────

export class NextTripError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "NextTripError";
  }
}

/** The request queued on this driver as their next trip, or null. */
export function queuedNextTripOf(prisma: PrismaClient, driverUserId: string) {
  return prisma.ride.findFirst({
    where: { nextTripDriverId: driverUserId, status: "REQUESTED", driverId: null },
    orderBy: { nextTripQueuedAt: "asc" },
  });
}

/** Whether this driver has a next trip queued (then: no new riders, no further offers). */
export async function hasQueuedNextTrip(prisma: PrismaClient, driverUserId: string): Promise<boolean> {
  return (await prisma.ride.count({ where: { nextTripDriverId: driverUserId, status: "REQUESTED", driverId: null } })) > 0;
}

type Zones = Awaited<ReturnType<typeof getZoneMap>>;

function pointOf(lat: number | null, lng: number | null, zoneId: string, zones: Zones): LatLngPoint | null {
  if (lat != null && lng != null) return { latitude: lat, longitude: lng };
  const z = zones.get(zoneId);
  return z ? { latitude: z.latitude, longitude: z.longitude } : null;
}

type BusyCar = Ride & { passengers: RidePassenger[]; driver: { driver: { lastLat: number | null; lastLng: number | null } | null } | null };

/** How soon this busy driver could reach `pickup`, measured from where their trip ends. */
function estimateFor(car: BusyCar, pickup: LatLngPoint, zones: Zones) {
  const from = driverPoint(car.driverId!, car.driver?.driver ?? null);
  const route: MovingRoute | null =
    routeOf(car.passengers, from, zones) ??
    // A trip with no seat rows (older rows): its own drop-off.
    (() => {
      const end = pointOf(car.dropoffLat, car.dropoffLng, car.dropoffZoneId, zones);
      const start = from ?? end;
      return start ? { from: start, pickups: [], dropoffs: end ? [end] : [] } : null;
    })();
  return route ? nextTripEstimate(route, pickup) : null;
}

/** About when this busy driver reaches the request's pickup (minutes), or null. */
export async function minutesToPickupFor(prisma: PrismaClient, driverUserId: string, request: Pick<Ride, "pickupLat" | "pickupLng" | "pickupZoneId">): Promise<number | null> {
  const [car, zones] = await Promise.all([
    prisma.ride.findFirst({
      where: { driverId: driverUserId, status: { in: [...ACTIVE_DRIVER_STATUSES] } },
      include: { passengers: true, driver: { select: { driver: { select: { lastLat: true, lastLng: true } } } } },
      orderBy: { createdAt: "desc" },
    }),
    getZoneMap(prisma),
  ]);
  const pickup = pointOf(request.pickupLat, request.pickupLng, request.pickupZoneId, zones);
  if (!pickup) return null;
  if (!car) {
    // Their trip just ended: straight from where they are.
    const at = await prisma.driver.findUnique({ where: { userId: driverUserId }, select: { lastLat: true, lastLng: true } });
    const from = driverPoint(driverUserId, at);
    return from ? nextTripEstimate({ from, pickups: [], dropoffs: [] }, pickup).minutesToPickup : null;
  }
  return estimateFor(car, pickup, zones)?.minutesToPickup ?? null;
}

/**
 * The busy drivers this request could be offered to as a next trip, soonest
 * at the pickup first (finishing their current trip, then driving there).
 */
export async function busyDriversFor(prisma: PrismaClient, request: RequestRow, now: Date = new Date()) {
  const zones = await getZoneMap(prisma);
  const pickup = pointOf(request.pickupLat, request.pickupLng, request.pickupZoneId, zones);
  if (!pickup) return [];
  const cars: BusyCar[] = await prisma.ride.findMany({
    where: {
      status: { in: [...ACTIVE_DRIVER_STATUSES] },
      isReviewDemo: false,
      driverId: { not: null },
      driver: {
        driver: { ...liveDriverWhere(now.getTime()), isApproved: true },
        // Declined this request: never offered it again.
        rideRejections: { none: { rideId: request.id, OR: [{ reason: null }, { reason: { not: "TIMED_OUT" } }] } },
        // One queued next trip per driver.
        nextTripRides: { none: { status: "REQUESTED", driverId: null } },
      },
    },
    include: { passengers: true, driver: { select: { driver: { select: { lastLat: true, lastLng: true } } } } },
  });
  const triedHere = tried.get(request.id);
  const possible = cars.filter(
    (car) =>
      appDrivers.has(car.driverId!) &&
      !triedHere?.has(car.driverId!) &&
      !car.passengers.some((p) => p.riderId === request.riderId && p.status !== "CANCELLED" && p.status !== "DROPPED_OFF"),
  );
  if (possible.length === 0) return [];
  // One next-trip offer at a time per driver (their app shows one).
  const offering = new Set<string>();
  for (const [rideId, round] of rounds) {
    if (rideId !== request.id && round.until > now.getTime()) for (const id of round.drivers.keys()) offering.add(id);
  }
  const out: Array<{ driverUserId: string; toPickupMeters: number; minutesToPickup: number }> = [];
  const seen = new Set<string>();
  for (const car of possible) {
    if (offering.has(car.driverId!) || seen.has(car.driverId!)) continue;
    const est = estimateFor(car, pickup, zones);
    if (!est) continue;
    seen.add(car.driverId!);
    out.push({ driverUserId: car.driverId!, toPickupMeters: est.toPickupMeters, minutesToPickup: est.minutesToPickup });
  }
  // Soonest at the pickup first (it used to be "trip ends closest", which put a
  // driver who hadn't picked up their own rider yet ahead of one about to finish).
  return out.sort((a, b) => a.minutesToPickup - b.minutesToPickup || a.toPickupMeters - b.toPickupMeters);
}

type OfferRide = RequestRow & { pickupZone: { name: string }; dropoffZone: { name: string } };

function names(ride: OfferRide) {
  const n = requestPlaceNames(ride, ride.pickupZone.name, ride.dropoffZone.name);
  return { pickupName: n.pickupPlaceName, dropoffName: n.dropoffPlaceName };
}

function money(ride: RequestRow) {
  const farePesewas = requestFare(ride.type, ride.passengers, ride.riderId);
  return { farePesewas, driverSharePesewas: splitFare(farePesewas).driverShare };
}

function offerView(ride: OfferRide, minutesToPickup: number, until: Date): NextTripOffer {
  return {
    rideId: ride.id,
    type: ride.type,
    seats: ride.occupancy,
    ...names(ride),
    pickupZoneId: ride.pickupZoneId,
    dropoffZoneId: ride.dropoffZoneId,
    ...money(ride),
    minutesToPickup,
    expiresAt: until.getTime(),
  };
}

const OFFER_INCLUDE = {
  pickupZone: { select: { name: true } },
  dropoffZone: { select: { name: true } },
  passengers: { select: { riderId: true, status: true, lockedFare: true } },
  rider: { select: { name: true } },
} as const;

/**
 * The queued trip, read for the driver it is queued on: the offer's fields
 * plus the rider's phone (only ever read for the driver it is queued on).
 */
const QUEUED_INCLUDE = { ...OFFER_INCLUDE, rider: { select: { name: true, phone: true } } } as const;

/** GET /driver/next-trip: the open offer to this driver and their queued next trip. */
export async function nextTripStateOf(prisma: PrismaClient, driverUserId: string, now: Date = new Date()): Promise<NextTripState> {
  const open = openOfferOf(driverUserId, now.getTime());
  const [offered, queued] = await Promise.all([
    open
      ? prisma.ride.findFirst({
          where: { id: open.rideId, status: "REQUESTED", driverId: null, nextTripDriverId: null, nextTripOfferUntil: { gt: now } },
          include: OFFER_INCLUDE,
        })
      : null,
    // Queued on THIS driver and still waiting: the only place the rider's
    // phone is read before the trip starts. Cancelled, given back or taken by
    // someone else, it no longer matches, so the phone goes with it.
    prisma.ride.findFirst({
      where: { status: "REQUESTED", driverId: null, nextTripDriverId: driverUserId },
      include: QUEUED_INCLUDE,
      orderBy: { nextTripQueuedAt: "asc" },
    }),
  ]);
  const offerMinutes = offered ? (open?.minutes ?? (await minutesToPickupFor(prisma, driverUserId, offered)) ?? 1) : 0;
  const queuedMinutes = queued ? ((await minutesToPickupFor(prisma, driverUserId, queued)) ?? queued.nextTripEtaMin ?? 1) : 0;
  return {
    offer: offered && open && !queued ? offerView(offered, offerMinutes, new Date(open.until)) : null,
    queued: queued ? queuedView(queued, queuedMinutes) : null,
  };
}

function queuedView(ride: OfferRide & { rider: { name: string; phone: string } }, minutesToPickup: number): QueuedNextTrip {
  return {
    rideId: ride.id,
    type: ride.type,
    seats: ride.occupancy,
    riderFirstName: firstName(ride.rider.name) || null,
    riderPhone: ride.rider.phone || null,
    ...names(ride),
    ...money(ride),
    minutesToPickup,
    queuedAt: (ride.nextTripQueuedAt ?? new Date()).toISOString(),
  };
}

function changed(driverUserId: string, rideId: string, change: NextTripChange): void {
  emitToDrivers([driverUserId], DRIVER_EVENTS.NEXT_TRIP_CHANGED, { rideId, change });
}

/**
 * The rider's card for the driver their request is queued on (rider's
 * search status): first name, car, plate, photo and phone, so they can
 * call each other as soon as it is accepted. Null when the driver can't be
 * read. Only asked for while the request is queued (searchStatus.ts).
 */
export async function nextTripDriverCard(prisma: PrismaClient, driverUserId: string): Promise<RiderNextTripDriver | null> {
  const user = await prisma.user.findUnique({
    where: { id: driverUserId },
    select: { name: true, phone: true, driver: { select: { carMake: true, carModel: true, carColor: true, plate: true, photoUrl: true } } },
  });
  if (!user) return null;
  return {
    firstName: firstName(user.name) || user.name,
    phone: user.phone || null,
    carMake: user.driver?.carMake ?? null,
    carModel: user.driver?.carModel ?? null,
    carColor: user.driver?.carColor ?? null,
    plate: user.driver?.plate ?? null,
    photoUrl: user.driver?.photoUrl ?? null,
  };
}

// ─── Offering ───────────────────────────────────────────────────────────────

/** Who normal dispatch reached just now (broadcastRide passes its plan; else worked out here). */
type Reached = { driverIds: readonly string[]; freeIds: readonly string[] };

/**
 * Next-trip offers for one request: when no free driver has it, every
 * eligible busy driver not yet offered it gets it at once, in one round.
 * The drivers offered (empty: it wasn't needed, wasn't allowed, a round is
 * already open, or there is nobody to offer it to).
 */
export async function runNextTripFallback(
  prisma: PrismaClient,
  rideId: string,
  now: Date = new Date(),
  reachedNow?: Reached,
): Promise<string[]> {
  if (!nextTripEnabled()) return [];
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, include: OFFER_INCLUDE });
  if (!ride || ride.status !== "REQUESTED" || ride.driverId || ride.isReviewDemo) return [];
  // Scheduled rides are unchanged: live requests only.
  if (ride.booking !== "LIVE") return [];
  if (ride.nextTripDriverId) return [];
  // One round at a time.
  if (ride.nextTripOfferUntil && ride.nextTripOfferUntil > now) return [];
  if (inHeadStart(ride, now)) return [];
  if (now.getTime() - (ride.broadcastStartedAt ?? ride.createdAt).getTime() >= searchWindowMs()) return [];
  // A free driver has it: they take it now, no need to queue it behind a trip.
  const reached = reachedNow ?? (await dispatchPlan(prisma, ride));
  if (reached.freeIds.length > 0) return [];

  // Shared cars it fits already have it as an add-to-car offer: not a next trip as well.
  const already = new Set(reached.driverIds);
  const busy = (await busyDriversFor(prisma, ride, now)).filter((b) => !already.has(b.driverUserId));
  if (busy.length === 0) return [];
  const until = new Date(now.getTime() + offerMs());
  const { count } = await prisma.ride.updateMany({
    where: {
      id: rideId,
      status: "REQUESTED",
      driverId: null,
      nextTripDriverId: null,
      OR: [{ nextTripOfferUntil: null }, { nextTripOfferUntil: { lte: now } }],
    },
    data: { nextTripOfferDriverId: null, nextTripOfferUntil: until },
  });
  if (count === 0) return [];

  const ids = busy.map((b) => b.driverUserId);
  endRound(rideId);
  const round: Round = { until: until.getTime(), drivers: new Map(busy.map((b) => [b.driverUserId, b.minutesToPickup])), timer: null };
  rounds.set(rideId, round);
  const triedHere = tried.get(rideId) ?? new Set<string>();
  for (const id of ids) triedHere.add(id);
  tried.set(rideId, triedHere);

  const started = (ride.broadcastStartedAt ?? ride.createdAt).getTime();
  for (const b of busy) {
    const offer = offerView(ride, b.minutesToPickup, until);
    emitToDrivers([b.driverUserId], DRIVER_EVENTS.NEXT_TRIP_OFFER, offer);
    // Their app may be in the background (navigating in a maps app).
    if (isPushEnabled()) {
      void sendPush(prisma, {
        userIds: [b.driverUserId],
        kind: "NEXT_TRIP_OFFER",
        rideId,
        text: { schedule: { title: "Next trip offer", body: `${offer.pickupName} → ${offer.dropoffName} · ${nextTripOfferLine(offer)}` } },
        dedupeKey: `next-trip:${rideId}:${b.driverUserId}`,
      });
    }
    noteSearchOfferedTo(rideId, started, b.driverUserId);
  }
  void recordOffers(prisma, rideId, ids, now);
  pushSearchStatus(prisma, rideId);

  round.timer = setTimeout(() => {
    round.timer = null;
    void expireNextTripOffer(prisma, rideId).catch((err) => logger.warn("next trip: expiry failed", { rideId, err }));
  }, offerMs() + 500);
  round.timer.unref?.();
  logger.info("next trip: offered", { rideId, drivers: ids.length });
  return ids;
}

/**
 * The round ran out with nobody accepting: every pop-up still open closes,
 * and the busy drivers not yet offered it get the next round. True if it had
 * run out.
 */
export async function expireNextTripOffer(prisma: PrismaClient, rideId: string, now: Date = new Date()): Promise<boolean> {
  const { count } = await prisma.ride.updateMany({
    where: { id: rideId, nextTripOfferUntil: { lte: now } },
    data: { nextTripOfferDriverId: null, nextTripOfferUntil: null },
  });
  if (count === 0) return false;
  for (const driverUserId of endRound(rideId)) {
    changed(driverUserId, rideId, "OFFER_CLOSED");
    void recordOfferAnswer(prisma, rideId, driverUserId, "TIMED_OUT", now);
  }
  await runNextTripFallback(prisma, rideId, now);
  return true;
}

/**
 * A busy driver declined (or their pop-up ran out): only they leave the
 * round. When nobody in it is left, the round ends and the next one starts.
 * True if they had it open.
 */
export async function passNextTripOffer(prisma: PrismaClient, rideId: string, driverUserId: string, now: Date = new Date()): Promise<boolean> {
  const round = rounds.get(rideId);
  if (!round?.drivers.delete(driverUserId)) return false;
  if (round.drivers.size > 0) return true;
  endRound(rideId);
  await prisma.ride.updateMany({
    where: { id: rideId, nextTripDriverId: null, nextTripOfferUntil: { not: null } },
    data: { nextTripOfferDriverId: null, nextTripOfferUntil: null },
  });
  await runNextTripFallback(prisma, rideId, now);
  return true;
}

// ─── Accepting, starting, giving back ───────────────────────────────────────

/** Why this driver's accept was refused, in words for their pop-up. */
async function acceptRefusal(prisma: PrismaClient, rideId: string, driverUserId: string): Promise<NextTripError> {
  const [gone, queuedAlready] = await Promise.all([
    prisma.ride.findUnique({ where: { id: rideId }, select: { status: true, driverId: true, nextTripDriverId: true } }),
    hasQueuedNextTrip(prisma, driverUserId),
  ]);
  if (queuedAlready) return new NextTripError("NEXT_TRIP_ALREADY_QUEUED", "You already have a next trip. Finish this trip and that one first.", 409);
  if (!gone || gone.status === "CANCELLED") return new NextTripError("RIDE_NOT_AVAILABLE", "The rider cancelled this request.", 409);
  // Another driver accepted first: a free driver took it, or another busy driver queued it.
  if (gone.driverId || gone.nextTripDriverId || gone.status !== "REQUESTED") {
    return new NextTripError("RIDE_NOT_AVAILABLE", "Already taken by another driver.", 409);
  }
  return new NextTripError("NEXT_TRIP_OFFER_CLOSED", "This offer has closed.", 409);
}

/**
 * A busy driver accepts the offer: queued on them, in one conditional UPDATE
 * that only succeeds while nobody has taken or queued it yet (first to
 * accept wins) and they have no other next trip queued. If their trip
 * already ended, it starts at once.
 */
export async function acceptNextTrip(
  prisma: PrismaClient,
  rideId: string,
  driverUserId: string,
): Promise<{ started: Ride | null; queued: QueuedNextTrip | null }> {
  if (!nextTripEnabled()) throw new NextTripError("NEXT_TRIP_OFF", "Next trips are switched off right now.", 409);
  // Only a driver this request's open round is on screen for (first to accept wins, in the UPDATE below).
  const eta = rounds.get(rideId)?.drivers.get(driverUserId) ?? null;
  if (eta === null) throw await acceptRefusal(prisma, rideId, driverUserId);
  const rows = await prisma.$queryRaw<Ride[]>`
    UPDATE "Ride" SET "nextTripDriverId" = ${driverUserId}, "nextTripQueuedAt" = now(), "nextTripEtaMin" = ${eta},
      "nextTripOfferDriverId" = NULL, "nextTripOfferUntil" = NULL
    WHERE id = ${rideId} AND status = 'REQUESTED' AND "driverId" IS NULL AND "nextTripDriverId" IS NULL
      -- One queued next trip per driver.
      AND NOT EXISTS (SELECT 1 FROM "Ride" q WHERE q."nextTripDriverId" = ${driverUserId} AND q.status = 'REQUESTED' AND q."driverId" IS NULL)
    RETURNING *`;
  const ride = rows[0];
  if (!ride) throw await acceptRefusal(prisma, rideId, driverUserId);
  // The rest of the round: their pop-ups close now ("taken"), whatever screen they're on.
  for (const other of endRound(rideId)) if (other !== driverUserId) changed(other, rideId, "OFFER_CLOSED");
  logger.info("next trip: queued", { rideId, driverUserId, minutesToPickup: eta });

  // Nobody else is offered it now: lists, pop-ups and the board drop it.
  noteRequestClosed(rideId);
  void prisma.driver
    .findMany({ where: { isOnline: true, isApproved: true, user: { isReviewDemo: false } }, select: { userId: true } })
    .then((drivers) => {
      const others = drivers.map((d) => d.userId).filter((id) => id !== driverUserId);
      emitOfferClosed(others, { rideId, reason: "TAKEN" });
      emitBoardChanged(others);
    })
    .catch((err) => logger.warn("next trip: closing offers failed", { rideId, err }));
  changed(driverUserId, rideId, "QUEUED");
  // The rider: "Your driver is finishing a trip nearby".
  pushSearchStatus(prisma, rideId);

  // Their trip ended while they were deciding: it is their trip now.
  const started = await startQueuedNextTrip(prisma, driverUserId);
  if (started) return { started, queued: null };
  // Still queued on this driver (the rider may have cancelled in between): their view, rider's phone included.
  const full = await prisma.ride.findFirst({
    where: { id: rideId, status: "REQUESTED", driverId: null, nextTripDriverId: driverUserId },
    include: QUEUED_INCLUDE,
  });
  return { started: null, queued: full ? queuedView(full, eta ?? full.nextTripEtaMin ?? 1) : null };
}

/**
 * The driver's trip ended (reofferToDriver, on every trip end): their queued
 * next trip becomes their trip — claimed with acceptedVia "next_trip", the
 * rider hears a driver is assigned, the app opens its pickup. Null when
 * there is none, the driver is still on a trip, or the rider cancelled it.
 */
export async function startQueuedNextTrip(prisma: PrismaClient, driverUserId: string): Promise<Ride | null> {
  const queued = await queuedNextTripOf(prisma, driverUserId);
  if (!queued) return null;
  const onTrip = await prisma.ride.count({ where: { driverId: driverUserId, status: { in: [...ACTIVE_DRIVER_STATUSES] } } });
  if (onTrip > 0) return null;
  const ride = await claimIfOpen(prisma, queued.id, driverUserId, NEXT_TRIP_ACCEPTED_VIA);
  if (!ride) return null;
  logger.info("next trip: started", { rideId: ride.id, driverUserId });
  changed(driverUserId, ride.id, "STARTED");
  emitRequestsChanged(driverUserId);
  await announceClaim(prisma, ride, driverUserId);
  return ride;
}

/**
 * The queued next trip goes back to normal search: the driver gave it back
 * (never offered to them again), went offline, or didn't finish in time.
 * The search starts afresh (a new window) and dispatch runs as for a new
 * request. False when it wasn't queued on this driver any more.
 */
export async function releaseNextTrip(
  prisma: PrismaClient,
  rideId: string,
  driverUserId: string,
  why: "GIVEN_BACK" | "DRIVER_GONE" | "TOO_LONG",
  now: Date = new Date(),
): Promise<boolean> {
  const { count } = await prisma.ride.updateMany({
    where: { id: rideId, nextTripDriverId: driverUserId, status: "REQUESTED", driverId: null },
    data: { nextTripDriverId: null, nextTripQueuedAt: null, nextTripEtaMin: null, broadcastStartedAt: now },
  });
  if (count === 0) return false;
  if (why === "GIVEN_BACK") {
    await prisma.rideRejection.upsert({
      where: { rideId_driverUserId: { rideId, driverUserId } },
      update: { reason: "DECLINED" },
      create: { rideId, driverUserId, reason: "DECLINED" },
    });
  }
  const triedHere = tried.get(rideId) ?? new Set<string>();
  triedHere.add(driverUserId);
  tried.set(rideId, triedHere);
  logger.info("next trip: back to search", { rideId, driverUserId, why });
  changed(driverUserId, rideId, "RELEASED");
  // The rider's screen: searching again (a new search start).
  emitRideEvent(rideId, "ride:status", { rideId, status: "REQUESTED" });
  await broadcastRide(prisma, rideId);
  // The driver can take riders into their car again.
  reofferToDriver(prisma, driverUserId);
  return true;
}

/** The rider cancelled a request queued on (or offered to) a busy driver: that driver hears at once. */
export async function nextTripClosed(prisma: PrismaClient, rideId: string): Promise<void> {
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, select: { nextTripDriverId: true, status: true } });
  if (!ride || ride.status === "REQUESTED") return;
  // Every busy driver it was still on screen for (taken by a free driver, cancelled, timed out).
  for (const driverUserId of endRound(rideId)) changed(driverUserId, rideId, "OFFER_CLOSED");
  // A trip that started from the queue keeps nextTripDriverId: it isn't "closed".
  if (ride.nextTripDriverId && ride.status === "CANCELLED") {
    changed(ride.nextTripDriverId, rideId, "CANCELLED");
    reofferToDriver(prisma, ride.nextTripDriverId);
  }
  tried.delete(rideId);
}

// ─── The sweep (every 30 s, index.ts) ───────────────────────────────────────

/**
 * - rounds whose timer was lost (a restart): the next round;
 * - queued trips whose driver is free (a start that was missed) start now;
 *   whose driver went offline, or hasn't finished in
 *   NEXT_TRIP_MAX_QUEUE_MINUTES: back to normal search;
 * - with the switch on, open requests that nobody has (no free driver, no
 *   car with space, no offer open): offered to a busy driver not yet tried
 *   (one who started a trip since, say).
 */
export async function sweepNextTrips(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  const lost = await prisma.ride.findMany({
    where: { status: "REQUESTED", nextTripOfferUntil: { lt: new Date(now.getTime() - 2000) } },
    select: { id: true },
  });
  for (const r of lost) await expireNextTripOffer(prisma, r.id, now);

  const queued = await prisma.ride.findMany({
    where: { status: "REQUESTED", driverId: null, nextTripDriverId: { not: null } },
    select: {
      id: true,
      nextTripDriverId: true,
      nextTripQueuedAt: true,
      nextTripDriver: { select: { driver: { select: { isOnline: true, lastHeartbeatAt: true } } } },
    },
  });
  const liveAfter = liveSince(now.getTime());
  for (const q of queued) {
    const driverUserId = q.nextTripDriverId!;
    if (await startQueuedNextTrip(prisma, driverUserId)) continue;
    const d = q.nextTripDriver?.driver;
    const live = Boolean(d?.isOnline && d.lastHeartbeatAt && d.lastHeartbeatAt >= liveAfter);
    if (!live) await releaseNextTrip(prisma, q.id, driverUserId, "DRIVER_GONE", now);
    else if (q.nextTripQueuedAt && now.getTime() - q.nextTripQueuedAt.getTime() > MAX_QUEUE_MS) {
      await releaseNextTrip(prisma, q.id, driverUserId, "TOO_LONG", now);
    }
  }

  if (!nextTripEnabled()) return;
  const open = await prisma.ride.findMany({
    where: {
      ...openRequestWhere(now),
      booking: "LIVE",
      isReviewDemo: false,
      OR: [{ nextTripOfferUntil: null }, { nextTripOfferUntil: { lte: now } }],
      AND: [notInHeadStartWhere(now)],
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  for (const r of open) await runNextTripFallback(prisma, r.id, now);
}
