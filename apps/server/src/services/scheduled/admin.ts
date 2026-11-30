import type { PrismaClient } from "@prisma/client";
import { firstName, scheduleDayStart } from "@rida/shared";
import { accraDay, startOfAccraDay } from "../admin/period";
import { getZoneMap } from "../zones/zoneCache";
import { estimatedPickupAt, seatsOf, stopOrder } from "./core";

const DAY_MS = 24 * 60 * 60_000;

/**
 * Admin site → Scheduled: one Accra day by slot and car (seats, status,
 * driver, leave-by, why it went live), that day's totals (bookings, seats,
 * cars, accepted, started, converted to live, no-shows, late cancels,
 * strikes) and the same counts for the last 14 days. No phones or pins.
 */
export async function scheduledDayForAdmin(prisma: PrismaClient, day: string | null, now: Date = new Date()) {
  const key = day ?? accraDay(now);
  const from = startOfAccraDay(key) ?? new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  const to = new Date(from.getTime() + DAY_MS);
  const recentFrom = new Date(from.getTime() - 13 * DAY_MS);

  const dayCarIds = (await prisma.scheduledCar.findMany({ where: { arriveBy: { gte: from, lt: to } }, select: { id: true } })).map((c) => c.id);
  const [cars, strikes, blocked, recentBookings, recentCars, recentStrikes, handBacks] = await Promise.all([
    prisma.scheduledCar.findMany({
      where: { arriveBy: { gte: from, lt: to } },
      include: { bookings: true, driver: { select: { name: true } } },
      orderBy: [{ arriveBy: "asc" }, { createdAt: "asc" }],
    }),
    prisma.scheduleStrike.count({ where: { createdAt: { gte: from, lt: to } } }),
    prisma.user.count({ where: { scheduleBlockedUntil: { gt: now } } }),
    prisma.scheduledBooking.findMany({
      where: { arriveBy: { gte: recentFrom, lt: to } },
      select: { arriveBy: true, seats: true, status: true, noShowAt: true, lateCancel: true },
    }),
    prisma.scheduledCar.findMany({ where: { arriveBy: { gte: recentFrom, lt: to } }, select: { arriveBy: true, status: true, acceptedAt: true, startedAt: true } }),
    prisma.scheduleStrike.findMany({ where: { createdAt: { gte: recentFrom, lt: to } }, select: { createdAt: true } }),
    // Drivers giving cars back and taking them again (the log), per car of the day.
    prisma.scheduledRideEvent.groupBy({
      by: ["carId", "kind"],
      where: { kind: { in: ["DRIVER_CANCELLED", "TAKEN_BACK"] }, carId: { in: dayCarIds } },
      _count: { _all: true },
    }),
  ]);
  const handBack = (carId: string, kind: string) => handBacks.find((h) => h.carId === carId && h.kind === kind)?._count._all ?? 0;

  const bookings = cars.flatMap((c) => c.bookings);
  const kept = bookings.filter((b) => b.status !== "CANCELLED");
  const totals = {
    bookings: bookings.length,
    seats: seatsOf(kept),
    cars: cars.filter((c) => c.bookings.length > 0).length,
    accepted: cars.filter((c) => c.acceptedAt !== null || c.status === "STARTED").length,
    started: cars.filter((c) => c.status === "STARTED").length,
    toLive: bookings.filter((b) => b.status === "LIVE").length,
    carsToLive: cars.filter((c) => c.status === "LIVE").length,
    noShows: bookings.filter((b) => b.noShowAt !== null).length,
    lateCancels: bookings.filter((b) => b.lateCancel).length,
    cancels: bookings.filter((b) => b.status === "CANCELLED").length,
    strikes,
    blockedRiders: blocked,
  };

  const slots = new Map<string, Array<Record<string, unknown>>>();
  for (const c of cars) {
    const at = c.arriveBy.toISOString();
    const live = c.bookings.filter((b) => b.status !== "CANCELLED");
    slots.set(at, [
      ...(slots.get(at) ?? []),
      {
        id: c.id,
        status: c.status,
        seats: seatsOf(live),
        bookings: live.length,
        cancelled: c.bookings.length - live.length,
        noShows: c.bookings.filter((b) => b.noShowAt !== null).length,
        driverName: c.driver?.name ?? null,
        acceptedVia: c.acceptedVia,
        offeredAt: c.offeredAt?.toISOString() ?? null,
        leaveBy: c.leaveBy?.toISOString() ?? null,
        liveReason: c.liveReason,
        rideId: c.rideId,
        givenBack: handBack(c.id, "DRIVER_CANCELLED"),
        takenBack: handBack(c.id, "TAKEN_BACK"),
      },
    ]);
  }

  const recent = Array.from({ length: 14 }, (_, i) => {
    const start = recentFrom.getTime() + i * DAY_MS;
    const inDay = (d: Date) => d.getTime() >= start && d.getTime() < start + DAY_MS;
    const b = recentBookings.filter((x) => inDay(x.arriveBy));
    const c = recentCars.filter((x) => inDay(x.arriveBy));
    return {
      day: accraDay(new Date(start)),
      bookings: b.length,
      seats: seatsOf(b.filter((x) => x.status !== "CANCELLED")),
      cars: c.length,
      started: c.filter((x) => x.status === "STARTED").length,
      toLive: b.filter((x) => x.status === "LIVE").length,
      noShows: b.filter((x) => x.noShowAt !== null).length,
      strikes: recentStrikes.filter((x) => inDay(x.createdAt)).length,
    };
  });

  return { day: key, from, totals, slots: [...slots].map(([arriveBy, list]) => ({ arriveBy, cars: list })), recent };
}

export interface TomorrowScheduledRow {
  carId: string;
  /** The estimated pickup (the driver's leave-by once one accepted). */
  pickupAround: string;
  arriveBy: string;
  pickupZone: string;
  dropoffZone: string;
  seats: number;
  bookings: number;
  /** A driver already took it (only once it's that day, so rarely before midnight). */
  accepted: boolean;
}

/**
 * Overview → "Tomorrow's scheduled rides" (2026-11-29), for planning how many
 * drivers to put on: tomorrow's (Accra) bookings still on, their seats, the
 * cars they make (a car is one driver's trip) and the cars in pickup order
 * with their zones. Zone names only, never a pin. Rider first names only
 * when `riderNames` (the admin; never the investor route).
 */
export async function scheduledTomorrow(
  prisma: PrismaClient,
  opts: { riderNames: boolean; limit?: number },
  now: Date = new Date(),
): Promise<{
  day: string;
  bookings: number;
  seats: number;
  cars: number;
  rows: Array<TomorrowScheduledRow & { riderFirstNames?: string[] }>;
  more: number;
}> {
  const from = new Date(scheduleDayStart(now.getTime()) + DAY_MS);
  const to = new Date(from.getTime() + DAY_MS);
  const [cars, zones] = await Promise.all([
    prisma.scheduledCar.findMany({
      where: { arriveBy: { gte: from, lt: to }, status: { in: ["OPEN", "ACCEPTED"] } },
      include: { bookings: { where: { status: "BOOKED" }, orderBy: { createdAt: "asc" }, include: opts.riderNames ? { rider: { select: { name: true } } } : undefined } },
    }),
    getZoneMap(prisma),
  ]);
  const withRiders = cars.filter((c) => c.bookings.length > 0);
  const zoneOf = (ids: string[]) => {
    const names = [...new Set(ids.map((id) => zones.get(id)?.name ?? "Unknown zone"))];
    return names.length > 1 ? `${names[0]} +${names.length - 1}` : (names[0] ?? "Unknown zone");
  };
  const rows = await Promise.all(
    withRiders.map(async (c) => {
      const ordered = stopOrder(c.bookings);
      const row: TomorrowScheduledRow & { riderFirstNames?: string[] } = {
        carId: c.id,
        pickupAround: (await estimatedPickupAt(prisma, c, c.bookings)).toISOString(),
        arriveBy: c.arriveBy.toISOString(),
        pickupZone: zoneOf(ordered.pickups.map((b) => b.pickupZoneId)),
        dropoffZone: zoneOf(ordered.dropoffs.map((b) => b.dropoffZoneId)),
        seats: seatsOf(c.bookings),
        bookings: c.bookings.length,
        accepted: c.status === "ACCEPTED",
      };
      if (opts.riderNames) {
        row.riderFirstNames = ordered.pickups.map((b) => firstName((b as typeof b & { rider?: { name: string } }).rider?.name) || "Rider");
      }
      return row;
    }),
  );
  rows.sort((a, b) => a.pickupAround.localeCompare(b.pickupAround) || a.pickupZone.localeCompare(b.pickupZone));
  const limit = opts.limit ?? 12;
  return {
    day: accraDay(from),
    bookings: withRiders.reduce((n, c) => n + c.bookings.length, 0),
    seats: withRiders.reduce((n, c) => n + seatsOf(c.bookings), 0),
    cars: withRiders.length,
    rows: rows.slice(0, limit),
    more: Math.max(0, rows.length - limit),
  };
}
