import type { PrismaClient } from "@prisma/client";
import {
  bonusDay,
  bonusForRiders,
  countBonusRiders,
  isBonusDay,
  type BonusTrip,
  type DriverBonusToday,
  type LaunchBonusRules,
} from "@rida/shared";
import { paidFareTotal, paidSeats } from "../ride/fares";
import { roadMetersBetween } from "../ride/farePricing";
import { getBonusSettings } from "./settings";

/**
 * A driver's launch bonus for an Accra day (rules: @rida/shared
 * driver/launchBonus.ts), from the trips they completed that day:
 *
 * - Shared: each seat DROPPED_OFF that day (droppedOffAt), its booking's seats;
 * - Ride alone: each ride COMPLETED that day (completedAt), 1 rider;
 * - review demo rides never count; cancelled and no-show bookings never reach
 *   DROPPED_OFF / a completed ride, so they never count.
 *
 * A booking's road distance is RidePassenger.tripMeters (measured when booked),
 * else worked out from its pins now; a booking with no pins can't be measured
 * and doesn't count.
 *
 * DriverDailyBonus keeps the result per driver per day. While the day lasts it
 * is recomputed (syncBonusDay: on the driver's card, the admin report and a
 * 5-minute sweep); the first sync after the day ends freezes it (finalizedAt),
 * so a later tier change never alters money already earned.
 */

export interface DriverDay {
  trips: BonusTrip[];
  faresPesewas: number;
}

const DAY_MS = 86_400_000;
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);

type Pin = { pickupLat: number | null; pickupLng: number | null; dropoffLat: number | null; dropoffLng: number | null };
function metersOf(seat: Pin & { tripMeters: number | null }): number | null {
  if (seat.tripMeters !== null) return seat.tripMeters;
  const a = seat.pickupLat !== null && seat.pickupLng !== null ? { latitude: seat.pickupLat, longitude: seat.pickupLng } : null;
  const b = seat.dropoffLat !== null && seat.dropoffLng !== null ? { latitude: seat.dropoffLat, longitude: seat.dropoffLng } : null;
  return roadMetersBetween(a, b);
}

/** Every driver's (or one driver's) completed bookings on an Accra day. */
export async function loadDriverDays(prisma: PrismaClient, day: string, driverUserId?: string): Promise<Map<string, DriverDay>> {
  const from = dayStart(day);
  const to = new Date(from.getTime() + DAY_MS);
  const driver = driverUserId ? { driverId: driverUserId } : { driverId: { not: null } };
  const seatSelect = {
    riderId: true,
    seats: true,
    status: true,
    tripMeters: true,
    lockedFare: true,
    fareCharged: true,
    droppedOffAt: true,
    pickupLat: true,
    pickupLng: true,
    dropoffLat: true,
    dropoffLng: true,
  } as const;
  const [shared, lone] = await Promise.all([
    prisma.ridePassenger.findMany({
      where: { status: "DROPPED_OFF", droppedOffAt: { gte: from, lt: to }, ride: { type: "SHARED", isReviewDemo: false, ...driver } },
      select: { ...seatSelect, ride: { select: { driverId: true } } },
    }),
    prisma.ride.findMany({
      where: { type: "LONE", status: "COMPLETED", completedAt: { gte: from, lt: to }, isReviewDemo: false, ...driver },
      select: { driverId: true, completedAt: true, passengers: { select: seatSelect, orderBy: { createdAt: "asc" } } },
    }),
  ]);
  const out = new Map<string, DriverDay>();
  const of = (id: string) => {
    let d = out.get(id);
    if (!d) out.set(id, (d = { trips: [], faresPesewas: 0 }));
    return d;
  };
  for (const s of shared) {
    const d = of(s.ride.driverId!);
    d.trips.push({ riderId: s.riderId, seats: s.seats, meters: metersOf(s), at: s.droppedOffAt! });
    d.faresPesewas += paidFareTotal("SHARED", [s]);
  }
  for (const r of lone) {
    const d = of(r.driverId!);
    const seat = paidSeats("LONE", r.passengers)[0];
    d.faresPesewas += paidFareTotal("LONE", r.passengers);
    if (seat) d.trips.push({ riderId: seat.riderId, seats: 1, meters: metersOf(seat), at: r.completedAt! });
  }
  return out;
}

/** One driver-day worked out (not saved). */
export function bonusFor(day: DriverDay | undefined, rules: LaunchBonusRules) {
  const counts = countBonusRiders(day?.trips ?? [], rules);
  return { ...counts, faresPesewas: day?.faresPesewas ?? 0, amountPesewas: bonusForRiders(counts.counted, rules.tiers) };
}

/**
 * Brings one Accra day's rows up to date (every driver, or one) and returns
 * how many were written. Nothing happens for a day the bonus doesn't cover
 * (off, before the first day, after the last day) or a day still to come.
 * Frozen rows are never touched; a past day's rows are frozen as they are
 * written.
 */
export async function syncBonusDay(prisma: PrismaClient, day: string, opts: { now?: Date; driverUserId?: string } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const rules = await getBonusSettings(prisma);
  if (!isBonusDay(day, rules) || day > bonusDay(now)) return 0;
  const past = day < bonusDay(now);
  const [days, existing] = await Promise.all([
    loadDriverDays(prisma, day, opts.driverUserId),
    prisma.driverDailyBonus.findMany({
      where: { day: dayStart(day), ...(opts.driverUserId ? { driverUserId: opts.driverUserId } : {}) },
      select: { driverUserId: true, finalizedAt: true },
    }),
  ]);
  const frozen = new Set(existing.filter((e) => e.finalizedAt).map((e) => e.driverUserId));
  const ids = new Set([...days.keys(), ...existing.map((e) => e.driverUserId)]);
  let written = 0;
  for (const id of ids) {
    if (frozen.has(id)) continue;
    const b = bonusFor(days.get(id), rules);
    const data = {
      riders: b.riders,
      countedRiders: b.counted,
      amountPesewas: b.amountPesewas,
      faresPesewas: b.faresPesewas,
      finalizedAt: past ? now : null,
    };
    await prisma.driverDailyBonus.upsert({
      where: { driverUserId_day: { driverUserId: id, day: dayStart(day) } },
      create: { driverUserId: id, day: dayStart(day), ...data },
      update: data,
    });
    written += 1;
  }
  return written;
}

/** Yesterday (to freeze it) and today, for every driver: the 5-minute sweep and the admin report. */
export async function syncRecentBonuses(prisma: PrismaClient, now: Date = new Date()): Promise<void> {
  const today = bonusDay(now);
  const yesterday = bonusDay(new Date(now.getTime() - DAY_MS));
  await syncBonusDay(prisma, yesterday, { now });
  await syncBonusDay(prisma, today, { now });
}

/** GET /driver/bonus: the driver app's "December launch bonus" card for today. */
export async function driverBonusToday(prisma: PrismaClient, driverUserId: string, now: Date = new Date()): Promise<DriverBonusToday> {
  const rules = await getBonusSettings(prisma);
  const day = bonusDay(now);
  const base = {
    day,
    tiers: rules.tiers,
    startsOn: rules.startsOn,
    endsOn: rules.endsOn,
    minTripMeters: rules.minTripMeters,
    maxPerRiderPerDay: rules.maxPerRiderPerDay,
  };
  if (!isBonusDay(day, rules)) {
    return { active: false, riders: 0, countedRiders: 0, bonusPesewas: 0, faresPesewas: 0, ...base };
  }
  await syncBonusDay(prisma, day, { now, driverUserId });
  const row = await prisma.driverDailyBonus.findUnique({ where: { driverUserId_day: { driverUserId, day: dayStart(day) } } });
  return {
    active: true,
    riders: row?.riders ?? 0,
    countedRiders: row?.countedRiders ?? 0,
    bonusPesewas: row?.amountPesewas ?? 0,
    faresPesewas: row?.faresPesewas ?? 0,
    ...base,
  };
}
