import type { Prisma, PrismaClient, ScheduledBooking, ScheduledCar } from "@prisma/client";
import {
  drivingMinutes,
  estimateEtaMinutes,
  planStops,
  leaveByFor,
  neighboursFrom,
  scheduleBlockUntil,
  strikesBlock,
  strikesCountFrom,
  type AreNeighbours,
  type GroupableBooking,
} from "@rida/shared";
import { logger } from "../../lib/logger";
import { getZoneAdjacency, getZoneMap } from "../zones/zoneCache";
import { scheduleSettings } from "./settings";

/**
 * Scheduled Shared rides (2026-11-27): what the rest of services/scheduled
 * shares. The rules are in @rida/shared rides/scheduled.ts.
 *
 * Tables: ScheduledCar (one per car in a slot), ScheduledBooking (a rider's
 * 1–3 seats in it), ScheduleStrike, ScheduledRideEvent (the analysis log),
 * ScheduleSetting. A car becomes a normal Ride when it starts (Ride.booking
 * SCHEDULED, scheduledCarId); a seat that becomes a live request is a normal
 * request (Ride.booking SCHEDULED_TO_LIVE).
 */

export type CarWithBookings = ScheduledCar & { bookings: ScheduledBooking[] };

/** Cars still to happen (bookings can join; the tick looks after them). */
export const UPCOMING_CAR_STATUSES = ["OPEN", "ACCEPTED"] as const;

/** A refused scheduled-ride action: an HTTP status, a code for the app and words for the rider or driver. */
export class ScheduleError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 409,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ScheduleError";
  }
}

/** The bookings still in a car. */
export function bookedOf(car: { bookings: ScheduledBooking[] }): ScheduledBooking[] {
  return car.bookings.filter((b) => b.status === "BOOKED");
}

export function seatsOf(bookings: ReadonlyArray<{ seats: number }>): number {
  return bookings.reduce((sum, b) => sum + b.seats, 0);
}

export function lockedTotal(bookings: ReadonlyArray<{ lockedFare: number }>): number {
  return bookings.reduce((sum, b) => sum + b.lockedFare, 0);
}

/** The parts of a booking that say where it goes (a booking, or a trip not yet booked). */
export type TripEnds = Pick<ScheduledBooking, "pickupZoneId" | "pickupLat" | "pickupLng" | "dropoffZoneId" | "dropoffLat" | "dropoffLng" | "seats">;

/** A booking as the grouping rules see it. */
export function groupable(b: TripEnds): GroupableBooking {
  return {
    pickup: { zoneId: b.pickupZoneId, latitude: b.pickupLat, longitude: b.pickupLng },
    dropoff: { zoneId: b.dropoffZoneId, latitude: b.dropoffLat, longitude: b.dropoffLng },
    seats: b.seats,
  };
}

/** Zone neighbours in service, either way round (the dispatch ones). */
export async function zoneNeighbours(prisma: PrismaClient): Promise<AreNeighbours> {
  return neighboursFrom(await getZoneAdjacency(prisma));
}

/** A car's bookings in stop order (@rida/shared planStops): pickups, and drop-offs; as booked when points are missing. */
export function stopOrder<T extends TripEnds>(bookings: readonly T[]): { pickups: T[]; dropoffs: T[]; meters: number | null } {
  const plan = planStops(bookings.map(groupable));
  if (!plan) return { pickups: [...bookings], dropoffs: [...bookings], meters: null };
  return { pickups: plan.pickupOrder.map((i) => bookings[i]!), dropoffs: plan.dropoffOrder.map((i) => bookings[i]!), meters: plan.meters };
}

/** Minutes for the car's whole route in stop order (pins; else the longest trip by zone centres). */
export async function tripMinutesFor(prisma: PrismaClient, bookings: readonly TripEnds[]): Promise<number> {
  const ordered = stopOrder(bookings);
  if (ordered.meters !== null && bookings.length > 0) return Math.max(1, Math.round(drivingMinutes(ordered.meters)));
  const zones = await getZoneMap(prisma);
  const point = (lat: number | null, lng: number | null, zoneId: string) => {
    if (lat != null && lng != null) return { latitude: lat, longitude: lng };
    const z = zones.get(zoneId);
    return z ? { latitude: z.latitude, longitude: z.longitude } : null;
  };
  let longest = 0;
  for (const b of bookings) {
    const m = estimateEtaMinutes(point(b.pickupLat, b.pickupLng, b.pickupZoneId), point(b.dropoffLat, b.dropoffLng, b.dropoffZoneId));
    if (m !== null) longest = Math.max(longest, m);
  }
  // Nothing to go on: a typical campus trip.
  return longest || 8;
}

/** The car's leave-by time for these bookings (never before `now`). */
export async function leaveByForCar(prisma: PrismaClient, arriveBy: Date, bookings: readonly ScheduledBooking[], now: Date): Promise<Date> {
  const trip = await tripMinutesFor(prisma, bookings);
  return new Date(leaveByFor(arriveBy.getTime(), trip, bookings.length, scheduleSettings(), now.getTime()));
}

/**
 * The estimated pickup (start of the pickup window) for a car's bookings:
 * the driver's leave-by once one accepted, else the leave-by these bookings
 * would get (@rida/shared leaveByFor). What the 30-minute heads-up, the
 * rider's "Pickup around" and the admin's tomorrow list use.
 */
export async function estimatedPickupAt(
  prisma: PrismaClient,
  car: Pick<ScheduledCar, "arriveBy" | "leaveBy" | "status">,
  bookings: readonly TripEnds[],
): Promise<Date> {
  if (car.status === "ACCEPTED" && car.leaveBy) return car.leaveBy;
  const trip = await tripMinutesFor(prisma, bookings);
  return new Date(leaveByFor(car.arriveBy.getTime(), trip, Math.max(1, bookings.length), scheduleSettings()));
}

/**
 * Take-back (2026-11-30): who last gave each of these cars back, if the car's
 * latest driver event is a give-back (DRIVER_CANCELLED, detail = the driver).
 * An accept or take-back after it (by anyone) ends it. Read from the
 * analysis log, which records every give-back and take-back.
 */
export async function lastGiveBacks(prisma: PrismaClient, carIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (carIds.length === 0) return out;
  const events = await prisma.scheduledRideEvent.findMany({
    where: { carId: { in: [...carIds] }, kind: { in: ["DRIVER_CANCELLED", "ACCEPTED", "TAKEN_BACK"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { carId: true, kind: true, detail: true },
  });
  const seen = new Set<string>();
  for (const e of events) {
    if (seen.has(e.carId)) continue;
    seen.add(e.carId);
    if (e.kind === "DRIVER_CANCELLED" && e.detail) out.set(e.carId, e.detail);
  }
  return out;
}

/**
 * Whether this driver may take this car back: they gave it back last, no one
 * has taken it since (it's still OPEN with no driver), and it hasn't started
 * (not past its time; a car that went live or started isn't OPEN).
 */
export function canTakeBack(car: Pick<ScheduledCar, "status" | "driverId" | "arriveBy">, driverUserId: string, gaveBackBy: string | undefined, now: Date): boolean {
  return car.status === "OPEN" && car.driverId === null && gaveBackBy === driverUserId && now < car.arriveBy;
}

type Db = PrismaClient | Prisma.TransactionClient;

/** One line in the analysis log. Never throws (a failed log line never undoes a booking). */
export async function logScheduleEvent(
  db: Db,
  event: { carId: string; kind: string; bookingId?: string | null; detail?: string | null },
): Promise<void> {
  try {
    await db.scheduledRideEvent.create({
      data: { carId: event.carId, kind: event.kind, bookingId: event.bookingId ?? null, detail: event.detail?.slice(0, 200) ?? null },
    });
  } catch (err) {
    logger.warn("scheduled: event log failed", { err, kind: event.kind, carId: event.carId });
  }
}

/**
 * A late cancel or a no-show: one strike (once per booking and kind). With
 * enough strikes since the window began (or the last block), the rider is
 * stopped from scheduling for `blockDays`. Returns when they're blocked
 * until, if this strike blocked them.
 */
export async function addStrike(
  prisma: PrismaClient,
  strike: { riderId: string; bookingId: string; carId: string; kind: "LATE_CANCEL" | "NO_SHOW" },
  now: Date = new Date(),
): Promise<{ blockedUntil: Date | null }> {
  const s = scheduleSettings();
  const { count } = await prisma.scheduleStrike.createMany({
    data: [{ riderId: strike.riderId, bookingId: strike.bookingId, kind: strike.kind, createdAt: now }],
    skipDuplicates: true,
  });
  if (count === 0) return { blockedUntil: null };
  await logScheduleEvent(prisma, { carId: strike.carId, bookingId: strike.bookingId, kind: "STRIKE", detail: strike.kind });

  const user = await prisma.user.findUnique({
    where: { id: strike.riderId },
    select: { scheduleBlockedAt: true, scheduleBlockedUntil: true },
  });
  if (user?.scheduleBlockedUntil && user.scheduleBlockedUntil > now) return { blockedUntil: null };
  const from = new Date(strikesCountFrom(now.getTime(), s, user?.scheduleBlockedAt?.getTime() ?? null));
  const strikes = await prisma.scheduleStrike.count({ where: { riderId: strike.riderId, createdAt: { gte: from } } });
  if (!strikesBlock(strikes, s)) return { blockedUntil: null };

  const until = new Date(scheduleBlockUntil(now.getTime(), s));
  await prisma.user.update({ where: { id: strike.riderId }, data: { scheduleBlockedAt: now, scheduleBlockedUntil: until } });
  await logScheduleEvent(prisma, { carId: strike.carId, bookingId: strike.bookingId, kind: "BLOCKED", detail: `${strikes} strikes` });
  return { blockedUntil: until };
}

/** Strikes that count against this rider now (the cancel sheet's warning). */
export async function strikesNow(prisma: PrismaClient, riderId: string, now: Date = new Date()): Promise<number> {
  const user = await prisma.user.findUnique({ where: { id: riderId }, select: { scheduleBlockedAt: true } });
  const from = new Date(strikesCountFrom(now.getTime(), scheduleSettings(), user?.scheduleBlockedAt?.getTime() ?? null));
  return prisma.scheduleStrike.count({ where: { riderId, createdAt: { gte: from } } });
}
