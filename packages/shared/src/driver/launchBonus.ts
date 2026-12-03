/**
 * The December launch bonus for drivers (2026-12-03): a bonus for each day by
 * the riders a driver carries that day, on top of their fares.
 *
 * - Riders = each paid seat picked up and dropped off (a 2-seat Shared
 *   booking is 2 riders; a Ride alone trip is 1, however many people).
 *   Cancelled and no-show bookings never count.
 * - A booking only counts when its road distance is at least `minTripMeters`
 *   (0.7 km), and the same rider's bookings count at most
 *   `maxPerRiderPerDay` times (2) per driver per day: the first ones, in the
 *   order they were dropped off.
 * - The tiers are TOTALS, not added up: 10 riders → GH₵100, 15 → GH₵150,
 *   20 → GH₵200, 30 → GH₵250 (the most a day).
 * - A day is an Accra day (UTC, no daylight saving): the count starts again
 *   at midnight.
 * - It runs from `startsOn` to `endsOn` inclusive (Accra days), while it is on.
 *
 * Money: commission is charged on fares only, never on the bonus. The bonus
 * is credited against the commission the driver owes; a bigger bonus means
 * CampusRide owes the driver the difference (paid out by an admin).
 */
import { formatCedis } from "../format/currency";

export interface BonusTier {
  /** Riders needed that day. */
  riders: number;
  /** The day's bonus once reached (a total, not added to the tier below). */
  pesewas: number;
}

export interface LaunchBonusRules {
  enabled: boolean;
  tiers: BonusTier[];
  /** First Accra day ("YYYY-MM-DD") it counts; null until it is first turned on. */
  startsOn: string | null;
  /** Last Accra day ("YYYY-MM-DD") it counts, inclusive. */
  endsOn: string;
  /** A booking shorter than this by road doesn't count. */
  minTripMeters: number;
  /** The same rider counts at most this many times per driver per day. */
  maxPerRiderPerDay: number;
}

export const DEFAULT_LAUNCH_BONUS: LaunchBonusRules = {
  enabled: false,
  tiers: [
    { riders: 10, pesewas: 10_000 },
    { riders: 15, pesewas: 15_000 },
    { riders: 20, pesewas: 20_000 },
    { riders: 30, pesewas: 25_000 },
  ],
  startsOn: null,
  endsOn: "2026-12-09",
  minTripMeters: 700,
  maxPerRiderPerDay: 2,
};

export const LAUNCH_BONUS_BOUNDS = {
  tiers: { min: 1, max: 8 },
  riders: { min: 1, max: 500 },
  /** GH₵1 to GH₵1,000 a day. */
  pesewas: { min: 100, max: 100_000 },
  minTripMeters: { min: 0, max: 10_000 },
  maxPerRiderPerDay: { min: 1, max: 20 },
} as const;

/** The Accra day of an instant, "YYYY-MM-DD" (Accra is UTC all year). */
export function bonusDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** Whether this Accra day counts: on, started, and not past the end. */
export function isBonusDay(day: string, rules: Pick<LaunchBonusRules, "enabled" | "startsOn" | "endsOn">): boolean {
  return rules.enabled && rules.startsOn !== null && day >= rules.startsOn && day <= rules.endsOn;
}

/** The tiers lowest first. */
export function sortedTiers(tiers: readonly BonusTier[]): BonusTier[] {
  return [...tiers].sort((a, b) => a.riders - b.riders);
}

/** The highest tier reached with `riders`, or null. */
export function bonusTierReached(riders: number, tiers: readonly BonusTier[]): BonusTier | null {
  let reached: BonusTier | null = null;
  for (const t of sortedTiers(tiers)) if (riders >= t.riders) reached = t;
  return reached;
}

/** The day's bonus for `riders` counted riders (pesewas). */
export function bonusForRiders(riders: number, tiers: readonly BonusTier[]): number {
  return bonusTierReached(riders, tiers)?.pesewas ?? 0;
}

/** The next tier to reach, or null once the top one is reached. */
export function nextBonusTier(riders: number, tiers: readonly BonusTier[]): BonusTier | null {
  return sortedTiers(tiers).find((t) => riders < t.riders) ?? null;
}

/** "13/15 riders: 2 more for GH₵150"; "30 riders: top bonus reached". */
export function bonusProgressText(riders: number, tiers: readonly BonusTier[]): string {
  const next = nextBonusTier(riders, tiers);
  if (!next) return `${riders} riders: top bonus reached`;
  const more = next.riders - riders;
  return `${riders}/${next.riders} riders: ${more} more for ${formatCedis(next.pesewas)}`;
}

/** How far to the next tier, 0–1 (from the tier below it). 1 once the top tier is reached. */
export function bonusProgressFraction(riders: number, tiers: readonly BonusTier[]): number {
  const next = nextBonusTier(riders, tiers);
  if (!next) return 1;
  const below = bonusTierReached(riders, tiers)?.riders ?? 0;
  return Math.max(0, Math.min(1, (riders - below) / (next.riders - below)));
}

/** "+GH₵50 bonus unlocked": what a new tier adds to the day's bonus. */
export function bonusUnlockedText(addedPesewas: number): string {
  return `+${formatCedis(addedPesewas)} bonus unlocked`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Wed 9 Dec" for "2026-12-09". */
export function bonusDayText(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "Ends Wed 9 Dec", "Ends today", "Ended Wed 9 Dec". */
export function bonusEndsText(endsOn: string, today: string): string {
  if (today > endsOn) return `Ended ${bonusDayText(endsOn)}`;
  if (today === endsOn) return "Ends today";
  return `Ends ${bonusDayText(endsOn)}`;
}

/** One completed booking, as the bonus counts it. */
export interface BonusTrip {
  riderId: string;
  /** Paid seats (Ride alone: 1). */
  seats: number;
  /** Road distance of the booking, or null when it can't be measured (doesn't count). */
  meters: number | null;
  /** When it was dropped off (orders a rider's bookings). */
  at: Date;
}

/** All the day's riders, and those the bonus counts. */
export function countBonusRiders(
  trips: readonly BonusTrip[],
  rules: Pick<LaunchBonusRules, "minTripMeters" | "maxPerRiderPerDay">,
): { riders: number; counted: number; tooShort: number; repeatRider: number } {
  const perRider = new Map<string, number>();
  let riders = 0;
  let counted = 0;
  let tooShort = 0;
  let repeatRider = 0;
  for (const t of [...trips].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const seats = Math.max(1, Math.floor(t.seats));
    riders += seats;
    if (t.meters === null || t.meters < rules.minTripMeters) {
      tooShort += seats;
      continue;
    }
    const n = perRider.get(t.riderId) ?? 0;
    if (n >= rules.maxPerRiderPerDay) {
      repeatRider += seats;
      continue;
    }
    perRider.set(t.riderId, n + 1);
    counted += seats;
  }
  return { riders, counted, tooShort, repeatRider };
}

/** Why a set of tiers can't be saved, or null. */
export function bonusTiersProblem(tiers: readonly BonusTier[]): string | null {
  const B = LAUNCH_BONUS_BOUNDS;
  if (tiers.length < B.tiers.min || tiers.length > B.tiers.max) return `Have from ${B.tiers.min} to ${B.tiers.max} tiers.`;
  if (!tiers.every((t) => Number.isInteger(t.riders) && t.riders >= B.riders.min && t.riders <= B.riders.max)) {
    return `Each tier's riders must be a whole number from ${B.riders.min} to ${B.riders.max}.`;
  }
  if (!tiers.every((t) => Number.isInteger(t.pesewas) && t.pesewas >= B.pesewas.min && t.pesewas <= B.pesewas.max)) {
    return `Each tier's bonus must be from ${formatCedis(B.pesewas.min)} to ${formatCedis(B.pesewas.max)}.`;
  }
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i]!.riders <= tiers[i - 1]!.riders) return "Each tier needs more riders than the one before.";
    if (tiers[i]!.pesewas <= tiers[i - 1]!.pesewas) return "Each tier's bonus must be bigger than the one before (they are totals).";
  }
  return null;
}

/** Why a whole bonus setup can't be saved, or null. */
export function launchBonusProblem(rules: LaunchBonusRules): string | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(rules.endsOn) || Number.isNaN(Date.parse(`${rules.endsOn}T00:00:00Z`))) return "Choose the last day.";
  if (rules.startsOn !== null && (!day.test(rules.startsOn) || Number.isNaN(Date.parse(`${rules.startsOn}T00:00:00Z`)))) return "Choose the first day.";
  if (rules.startsOn !== null && rules.startsOn > rules.endsOn) return "The last day can't be before the first day.";
  const B = LAUNCH_BONUS_BOUNDS;
  if (!Number.isInteger(rules.minTripMeters) || rules.minTripMeters < B.minTripMeters.min || rules.minTripMeters > B.minTripMeters.max) {
    return "The shortest trip that counts must be from 0 to 10 km.";
  }
  if (!Number.isInteger(rules.maxPerRiderPerDay) || rules.maxPerRiderPerDay < B.maxPerRiderPerDay.min || rules.maxPerRiderPerDay > B.maxPerRiderPerDay.max) {
    return "The same rider can count from 1 to 20 times a day.";
  }
  return bonusTiersProblem(rules.tiers);
}

/** What GET /driver/bonus answers (the driver app's "December launch bonus" card). */
export interface DriverBonusToday {
  /** Shown at all: on, and today is (or was) in its days. Off: the app hides the card. */
  active: boolean;
  /** Today, Accra ("YYYY-MM-DD"). */
  day: string;
  /** Riders carried today (every paid seat). */
  riders: number;
  /** Of those, the ones the bonus counts. */
  countedRiders: number;
  /** Today's bonus so far. */
  bonusPesewas: number;
  /** Today's fares (what riders paid, wait fees included). */
  faresPesewas: number;
  tiers: BonusTier[];
  startsOn: string | null;
  endsOn: string;
  minTripMeters: number;
  maxPerRiderPerDay: number;
}
