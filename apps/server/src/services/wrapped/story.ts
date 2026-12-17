import type { Place, PrismaClient } from "@prisma/client";
import {
  computeWrappedStory,
  firstNameOf,
  haversineDistanceMeters,
  rankWrappedRiders,
  type WrappedEnd,
  type WrappedRankRow,
  type WrappedRequestInput,
  type WrappedStory,
  type WrappedTripInput,
} from "@rida/shared";
import { isTestAccount } from "../admin/kpis";
import { seatFare, type RideKind } from "../ride/fares";
import { estimateRoute } from "../routing/campusRoutes";
import { onWrappedSettingChange, readWrappedSetting, wrappedPeriod, type StoredWrapped } from "./settings";

/**
 * A rider's Wrapped story (@rida/shared wrapped/wrapped.ts has the rules),
 * from their OWN rows only. Nothing about any other rider leaves here: the
 * ranking is worked out over everyone, but only this rider's place is kept.
 *
 * What counts:
 * - Requests: the rider's Ride rows in the period (not review demo), except
 *   the rows a driver-cancel moved them to (DriverCancellation.rebookedRideId:
 *   the same request searching again) and scheduled cars' trips (their
 *   booking is counted instead); plus their scheduled bookings, except those
 *   that became a live request (that Ride row is counted already).
 * - Completed trips: their paid seats on COMPLETED rides ended in the period
 *   (Shared: dropped off; Ride alone: their seat, which is never marked
 *   dropped off), fares as stored on the seat (services/ride/fares.ts).
 * - Places: the Place picked, else the nearest active Place within 150 m of
 *   the pin, else the pin's label (no category), else the zone.
 * - Distance: the seat's tripMeters (from 2026-12-03), else the road route
 *   between the pins, else between the zone centres.
 *
 * Cached per rider for an hour, and the ranking for everyone for an hour; a
 * change to the setting empties both.
 */

const STORY_TTL_MS = 60 * 60 * 1000;
const NEAR_PLACE_METERS = 150;

const stories = new Map<string, { at: number; story: WrappedStory | null }>();
let ranking: { at: number; key: string; ranks: Map<string, number> } | null = null;

export function clearWrappedCaches(): void {
  stories.clear();
  ranking = null;
}
onWrappedSettingChange(clearWrappedCaches);

interface PinEnd {
  placeId: string | null;
  lat: number | null;
  lng: number | null;
  label: string | null;
  zoneId: string;
}

interface World {
  byId: Map<string, Place>;
  active: Place[];
  zones: Map<string, { name: string; latitude: number; longitude: number }>;
}

async function loadWorld(prisma: PrismaClient): Promise<World> {
  const [places, zones] = await Promise.all([prisma.place.findMany(), prisma.zone.findMany()]);
  return {
    byId: new Map(places.map((p) => [p.id, p])),
    active: places.filter((p) => p.isActive),
    zones: new Map(zones.map((z) => [z.id, { name: z.name, latitude: z.latitude, longitude: z.longitude }])),
  };
}

function placeEnd(p: Place): WrappedEnd {
  return { key: `place:${p.id}`, name: p.name, category: p.category, farEnd: p.farEnd };
}

/** One end of a request as the story sees it. Exported for the tests. */
export function resolveEnd(world: World, end: PinEnd): WrappedEnd {
  const picked = end.placeId ? world.byId.get(end.placeId) : undefined;
  if (picked) return placeEnd(picked);
  if (end.lat !== null && end.lng !== null) {
    let best: { place: Place; meters: number } | null = null;
    for (const place of world.active) {
      const meters = haversineDistanceMeters({ latitude: end.lat, longitude: end.lng }, place);
      if (meters <= NEAR_PLACE_METERS && (!best || meters < best.meters)) best = { place, meters };
    }
    if (best) return placeEnd(best.place);
  }
  const label = end.label?.trim();
  if (label) return { key: `label:${label.toLowerCase()}`, name: label, category: null, farEnd: null };
  return { key: `zone:${end.zoneId}`, name: world.zones.get(end.zoneId)?.name ?? "Campus", category: null, farEnd: null };
}

const pinColumns = {
  pickupPlaceId: true,
  pickupLat: true,
  pickupLng: true,
  pickupLabel: true,
  pickupZoneId: true,
  dropoffPlaceId: true,
  dropoffLat: true,
  dropoffLng: true,
  dropoffLabel: true,
  dropoffZoneId: true,
} as const;

type PinRow = {
  pickupPlaceId: string | null;
  pickupLat: number | null;
  pickupLng: number | null;
  pickupLabel: string | null;
  pickupZoneId: string;
  dropoffPlaceId: string | null;
  dropoffLat: number | null;
  dropoffLng: number | null;
  dropoffLabel: string | null;
  dropoffZoneId: string;
};

const ends = (r: PinRow) => ({
  pickup: { placeId: r.pickupPlaceId, lat: r.pickupLat, lng: r.pickupLng, label: r.pickupLabel, zoneId: r.pickupZoneId },
  dropoff: { placeId: r.dropoffPlaceId, lat: r.dropoffLat, lng: r.dropoffLng, label: r.dropoffLabel, zoneId: r.dropoffZoneId },
});

/** The road distance of a trip without tripMeters: between its pins, else its zone centres. */
function tripMeters(world: World, r: PinRow): number {
  const a = r.pickupLat !== null && r.pickupLng !== null ? { latitude: r.pickupLat, longitude: r.pickupLng } : world.zones.get(r.pickupZoneId);
  const b = r.dropoffLat !== null && r.dropoffLng !== null ? { latitude: r.dropoffLat, longitude: r.dropoffLng } : world.zones.get(r.dropoffZoneId);
  if (!a || !b) return 0;
  const points = [
    { latitude: a.latitude, longitude: a.longitude },
    { latitude: b.latitude, longitude: b.longitude },
  ];
  return estimateRoute(points)?.distanceMeters ?? Math.round(haversineDistanceMeters(points[0]!, points[1]!) * 1.3);
}

/** A seat that was paid for (services/ride/fares.ts paidSeats, one seat at a time). */
const isPaidSeat = (type: RideKind, status: string) => (type === "LONE" ? status !== "CANCELLED" : status === "DROPPED_OFF");

/** Everyone's place by completed trips (riders' own data stays here). */
async function ranks(prisma: PrismaClient, period: { start: Date; end: Date }): Promise<Map<string, number>> {
  const key = `${period.start.toISOString()}|${Math.floor(period.end.getTime() / STORY_TTL_MS)}`;
  if (ranking && ranking.key === key && Date.now() - ranking.at < STORY_TTL_MS) return ranking.ranks;
  const seats = await prisma.ridePassenger.findMany({
    where: { ride: { status: "COMPLETED", isReviewDemo: false, completedAt: { gte: period.start, lte: period.end } } },
    select: {
      riderId: true,
      status: true,
      lockedFare: true,
      fareCharged: true,
      ride: { select: { type: true, completedAt: true } },
      rider: { select: { phone: true, name: true, isReviewDemo: true } },
    },
  });
  const rows = new Map<string, WrappedRankRow>();
  for (const s of seats) {
    if (!isPaidSeat(s.ride.type, s.status) || isTestAccount(s.rider)) continue;
    const at = s.ride.completedAt!;
    const row = rows.get(s.riderId) ?? { riderId: s.riderId, completed: 0, spentPesewas: 0, firstCompletedAt: at };
    row.completed += 1;
    row.spentPesewas += seatFare(s.ride.type, s);
    if (at < row.firstCompletedAt) row.firstCompletedAt = at;
    rows.set(s.riderId, row);
  }
  const result = rankWrappedRiders([...rows.values()]);
  ranking = { at: Date.now(), key, ranks: result };
  return result;
}

/** The story itself, uncached. Null: no requests in the period (no Wrapped). */
export async function buildWrappedStory(
  prisma: PrismaClient,
  riderId: string,
  setting: StoredWrapped,
  now = new Date(),
): Promise<WrappedStory | null> {
  const period = wrappedPeriod(setting, now);
  const inPeriod = { gte: period.start, lte: period.end };
  const user = await prisma.user.findUnique({ where: { id: riderId }, select: { id: true, name: true, createdAt: true } });
  if (!user) return null;

  const [rides, rebooks, bookings, seats, world] = await Promise.all([
    prisma.ride.findMany({
      where: { riderId, isReviewDemo: false, createdAt: inPeriod, booking: { not: "SCHEDULED" } },
      select: { id: true, createdAt: true, ...pinColumns },
    }),
    prisma.driverCancellation.findMany({ where: { riderId, rebookedRideId: { not: null } }, select: { rebookedRideId: true } }),
    prisma.scheduledBooking.findMany({
      where: { riderId, createdAt: inPeriod, status: { not: "LIVE" } },
      select: { arriveBy: true, ...pinColumns },
    }),
    prisma.ridePassenger.findMany({
      where: { riderId, ride: { status: "COMPLETED", isReviewDemo: false, completedAt: inPeriod } },
      select: {
        status: true,
        lockedFare: true,
        fareCharged: true,
        tripMeters: true,
        ...pinColumns,
        ride: { select: { type: true, booking: true, completedAt: true } },
      },
    }),
    loadWorld(prisma),
  ]);

  const rebooked = new Set(rebooks.map((r) => r.rebookedRideId));
  const toRequest = (at: Date, row: PinRow): WrappedRequestInput => {
    const e = ends(row);
    return { at, pickup: resolveEnd(world, e.pickup), dropoff: resolveEnd(world, e.dropoff) };
  };
  const requests: WrappedRequestInput[] = [
    ...rides.filter((r) => !rebooked.has(r.id)).map((r) => toRequest(r.createdAt, r)),
    ...bookings.map((b) => toRequest(b.arriveBy, b)),
  ];
  if (requests.length === 0) return null;

  const trips: WrappedTripInput[] = seats
    .filter((s) => isPaidSeat(s.ride.type, s.status))
    .map((s) => ({
      at: s.ride.completedAt!,
      farePesewas: seatFare(s.ride.type, s),
      meters: s.tripMeters ?? tripMeters(world, s),
      shared: s.ride.type === "SHARED",
      scheduled: s.ride.booking !== "LIVE",
    }));

  const [earlier, totalRiders, rankMap] = await Promise.all([
    prisma.user.count({
      where: {
        role: "RIDER",
        isReviewDemo: false,
        OR: [{ createdAt: { lt: user.createdAt } }, { createdAt: user.createdAt, id: { lt: user.id } }],
      },
    }),
    prisma.user.count({ where: { role: "RIDER", isReviewDemo: false } }),
    ranks(prisma, period),
  ]);

  return computeWrappedStory({
    firstName: firstNameOf(user.name),
    joinedAt: user.createdAt,
    riderNumber: earlier + 1,
    requests,
    trips,
    rank: rankMap.get(riderId) ?? null,
    totalRiders,
    periodStart: period.start,
    periodEnd: setting.periodEnd ?? period.end,
  });
}

/** The story, cached an hour per rider. Null: no Wrapped for them. */
export async function wrappedStoryFor(prisma: PrismaClient, riderId: string): Promise<WrappedStory | null> {
  const kept = stories.get(riderId);
  if (kept && Date.now() - kept.at < STORY_TTL_MS) return kept.story;
  const setting = await readWrappedSetting(prisma);
  const story = await buildWrappedStory(prisma, riderId, setting);
  stories.set(riderId, { at: Date.now(), story });
  return story;
}
