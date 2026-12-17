/**
 * CampusRide Wrapped ("Founding Riders, Semester 1"): a rider's own ride
 * story, as tap-through slides in the rider app and a share card.
 *
 * Pure. The server (services/wrapped) reads the rider's rows, turns each end
 * of each request into a WrappedEnd (a Place, the nearest Place within 150 m,
 * a pin's label, or the zone), and calls computeWrappedStory. The app and the
 * share card build their words from the story with wrappedSlides /
 * wrappedCard (wrapped/slides.ts), so all three always say the same thing.
 *
 * Times are Ghana time, which is UTC all year (no daylight saving), so an
 * hour or a day is read straight off the UTC clock.
 */
import type { PlaceCategory } from "../places/campusPlaces";
import type { FarEnd } from "../pricing/farTrips";

/** GET: the signed-in rider's Wrapped. */
export const WRAPPED_PATH = "/me/wrapped";
/** The admin setting (GET / PUT). */
export const ADMIN_WRAPPED_PATH = "/admin/wrapped";

/** The first moment Wrapped counts: CampusRide's public launch. */
export const WRAPPED_PERIOD_START = "2026-11-22T17:20:05.000Z";
/** The admin title before one is set: "CampusRide Wrapped · Semester 1". */
export const WRAPPED_DEFAULT_TITLE = "Semester 1";
export const WRAPPED_TITLE_MAX = 40;

/** Walking pace for "minutes your legs got back". */
export const WALKING_KMH = 5;
/** Fewer requests than this: not enough to say what kind of rider; "Founding Rider". */
export const MIN_REQUESTS_FOR_TYPE = 3;
/** Ranked riders shown their place. */
export const TOP_RIDERS = 100;

export const TIME_TYPES = ["EARLY_BIRD", "MIDDAY_RUSHER", "AFTERNOON_HUSTLER", "LATE_BLOOMER"] as const;
export type WrappedTimeType = (typeof TIME_TYPES)[number];

/** In tie order: on equal scores the earlier one wins. */
export const RIDER_TYPES = ["SCHOLAR", "FOODIE", "SOCIAL_BUTTERFLY", "HOMEBODY", "COMMUTER", "EXPLORER", "FOUNDING_RIDER"] as const;
export type WrappedRiderType = (typeof RIDER_TYPES)[number];

export const RIDE_STYLES = ["SQUAD_RIDER", "SOLO_VIP", "THE_PLANNER"] as const;
export type WrappedRideStyle = (typeof RIDE_STYLES)[number];

/** A "Believer" (asked, never rode), a "Patient One" (asked a lot, rode little), or regular. */
export type WrappedSegment = "BELIEVER" | "PATIENT" | "REGULAR";

/** One end of a request, as the server resolved it. */
export interface WrappedEnd {
  /** Same key = same spot ("place:<id>", "label:<text>", "zone:<id>"). */
  key: string;
  name: string;
  /** Null: a pin with no place near it. */
  category: PlaceCategory | null;
  farEnd: FarEnd | null;
}

export interface WrappedRequestInput {
  /** When the rider asked (a scheduled booking: the time it was for). */
  at: Date;
  pickup: WrappedEnd;
  dropoff: WrappedEnd;
}

export interface WrappedTripInput {
  /** When it ended. */
  at: Date;
  /** What this rider paid for their booking (all its seats), pesewas. */
  farePesewas: number;
  /** Road distance of their trip. */
  meters: number;
  shared: boolean;
  /** A scheduled booking (its car, or the live request it became). */
  scheduled: boolean;
}

export interface WrappedInput {
  firstName: string;
  joinedAt: Date;
  /** Position by account creation ("Rider #312"). */
  riderNumber: number;
  requests: readonly WrappedRequestInput[];
  trips: readonly WrappedTripInput[];
  /** Place among riders with a completed trip, if in the top 100. */
  rank: number | null;
  /** Rider accounts, for "out of {total}+ riders". */
  totalRiders: number;
  /** The period, for "{n} weeks". */
  periodStart: Date;
  periodEnd: Date;
}

export interface WrappedPlaceCount {
  name: string;
  count: number;
}

export interface WrappedStory {
  firstName: string;
  joinedAt: string;
  riderNumber: number;
  weeks: number;
  requests: number;
  completed: number;
  /** Private: shown in the app, never on the share card. */
  spentPesewas: number;
  activeDays: number;
  topPlaces: WrappedPlaceCount[];
  topRoute: { from: string; to: string; count: number } | null;
  timeType: WrappedTimeType;
  riderType: WrappedRiderType;
  /** Different drop-off places (the Explorer's {n}). */
  distinctPlaces: number;
  rideStyle: WrappedRideStyle | null;
  segment: WrappedSegment;
  rank: number | null;
  totalRiders: number;
  walkingKm: number;
  walkingMinutes: number;
}

// ─── Small pieces ───────────────────────────────────────────────────────────

/** Ghana time is UTC. */
export function wrappedTimeType(hour: number): WrappedTimeType {
  if (hour < 10) return "EARLY_BIRD";
  if (hour < 14) return "MIDDAY_RUSHER";
  if (hour < 17) return "AFTERNOON_HUSTLER";
  return "LATE_BLOOMER";
}

export function wrappedSegment(requests: number, completed: number): WrappedSegment {
  if (completed === 0) return "BELIEVER";
  if (requests >= 5 && completed / requests < 0.3) return "PATIENT";
  return "REGULAR";
}

/** Top 100 riders are told the regular story (rides, money, walking, the regular thank-you). */
export function storySegment(story: Pick<WrappedStory, "segment" | "rank">): WrappedSegment {
  return story.rank !== null && story.rank <= TOP_RIDERS ? "REGULAR" : story.segment;
}

/** Most common value; ties go to the one listed first in `order` (or seen first). */
function mostCommon<T>(values: readonly T[], order?: readonly T[]): { value: T; count: number } | null {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: { value: T; count: number } | null = null;
  const candidates = order ? order.filter((o) => counts.has(o)) : [...counts.keys()];
  for (const value of candidates) {
    const count = counts.get(value)!;
    if (!best || count > best.count) best = { value, count };
  }
  return best;
}

const isHome = (e: WrappedEnd) => e.category === "HALL" || e.category === "HOSTEL";
const isOuter = (e: WrappedEnd) => e.farEnd === "SOUTH" || e.category === "HOSTEL";

/**
 * The rider type from where their requests went (drop-offs), each scored as
 * its share over its threshold; the highest score of at least 1 wins, ties in
 * RIDER_TYPES order. Fewer than 3 requests, or no type reaching its
 * threshold: FOUNDING_RIDER.
 *
 * - Scholar: FACULTY is the largest category (threshold 30%).
 * - Foodie: FOOD ≥ 25%.
 * - Social Butterfly: halls/hostels that aren't home ≥ 40%.
 * - Homebody: home ≥ 40%. Home = their most common HALL/HOSTEL pickup.
 * - Commuter: more than 50% of trips have exactly one end at Diaspora (SOUTH) or a HOSTEL.
 * - Explorer: 6+ different drop-off places.
 */
export function wrappedRiderType(requests: readonly WrappedRequestInput[]): { type: WrappedRiderType; distinctPlaces: number } {
  const distinctPlaces = new Set(requests.map((r) => r.dropoff.key)).size;
  const n = requests.length;
  if (n < MIN_REQUESTS_FOR_TYPE) return { type: "FOUNDING_RIDER", distinctPlaces };

  const home = mostCommon(requests.filter((r) => isHome(r.pickup)).map((r) => r.pickup.key))?.value ?? null;
  const byCategory = new Map<PlaceCategory, number>();
  for (const r of requests) if (r.dropoff.category) byCategory.set(r.dropoff.category, (byCategory.get(r.dropoff.category) ?? 0) + 1);
  const faculty = byCategory.get("FACULTY") ?? 0;
  const facultyLargest = faculty > 0 && [...byCategory].every(([c, k]) => c === "FACULTY" || k < faculty);
  const share = (count: number) => count / n;

  const scores: Record<Exclude<WrappedRiderType, "FOUNDING_RIDER">, number> = {
    SCHOLAR: facultyLargest ? share(faculty) / 0.3 : 0,
    FOODIE: share(byCategory.get("FOOD") ?? 0) / 0.25,
    SOCIAL_BUTTERFLY: share(requests.filter((r) => isHome(r.dropoff) && r.dropoff.key !== home).length) / 0.4,
    HOMEBODY: home ? share(requests.filter((r) => r.dropoff.key === home).length) / 0.4 : 0,
    // "More than 50%": exactly half isn't a majority.
    COMMUTER: (() => {
      const k = requests.filter((r) => isOuter(r.pickup) !== isOuter(r.dropoff)).length;
      return k * 2 > n ? share(k) / 0.5 : 0;
    })(),
    EXPLORER: distinctPlaces / 6,
  };
  let best: WrappedRiderType = "FOUNDING_RIDER";
  // Only a type that reaches its threshold (score 1) can win.
  let bestScore = 1 - 1e-9;
  for (const type of RIDER_TYPES) {
    if (type === "FOUNDING_RIDER") continue;
    if (scores[type] > bestScore) {
      best = type;
      bestScore = scores[type];
    }
  }
  return { type: best, distinctPlaces };
}

/** Planner if any trip was scheduled; else Squad (mostly Shared) or Solo VIP (mostly alone); an even split: none. */
export function wrappedRideStyle(trips: readonly WrappedTripInput[]): WrappedRideStyle | null {
  if (trips.length === 0) return null;
  if (trips.some((t) => t.scheduled)) return "THE_PLANNER";
  const shared = trips.filter((t) => t.shared).length;
  if (shared * 2 > trips.length) return "SQUAD_RIDER";
  if (shared * 2 < trips.length) return "SOLO_VIP";
  return null;
}

/** Top places by drop-off count; ties: the one asked for most recently. */
export function wrappedTopPlaces(requests: readonly WrappedRequestInput[], limit = 3): WrappedPlaceCount[] {
  const byKey = new Map<string, { name: string; count: number; last: number }>();
  for (const r of requests) {
    const e = byKey.get(r.dropoff.key) ?? { name: r.dropoff.name, count: 0, last: 0 };
    e.count += 1;
    e.last = Math.max(e.last, r.at.getTime());
    byKey.set(r.dropoff.key, e);
  }
  return [...byKey.values()]
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .slice(0, limit)
    .map(({ name, count }) => ({ name, count }));
}

/** The most common pickup → drop-off pair (never a trip to the same spot). */
export function wrappedTopRoute(requests: readonly WrappedRequestInput[]): WrappedStory["topRoute"] {
  const names = new Map<string, { from: string; to: string }>();
  const keys: string[] = [];
  for (const r of requests) {
    if (r.pickup.key === r.dropoff.key) continue;
    const key = `${r.pickup.key}\u0000${r.dropoff.key}`;
    names.set(key, { from: r.pickup.name, to: r.dropoff.name });
    keys.push(key);
  }
  const best = mostCommon(keys);
  return best ? { ...names.get(best.value)!, count: best.count } : null;
}

// ─── The story ──────────────────────────────────────────────────────────────

/** The rider's story, or null with no requests (no Wrapped). */
export function computeWrappedStory(input: WrappedInput): WrappedStory | null {
  const { requests, trips } = input;
  if (requests.length === 0) return null;

  const time = mostCommon(
    requests.map((r) => wrappedTimeType(r.at.getUTCHours())),
    TIME_TYPES,
  )!;
  const { type, distinctPlaces } = wrappedRiderType(requests);
  const km = trips.reduce((sum, t) => sum + Math.max(0, t.meters), 0) / 1000;
  const weekMs = 7 * 24 * 3600 * 1000;

  return {
    firstName: input.firstName,
    joinedAt: input.joinedAt.toISOString(),
    riderNumber: input.riderNumber,
    weeks: Math.max(1, Math.round((input.periodEnd.getTime() - input.periodStart.getTime()) / weekMs)),
    requests: requests.length,
    completed: trips.length,
    spentPesewas: trips.reduce((sum, t) => sum + t.farePesewas, 0),
    activeDays: new Set(requests.map((r) => r.at.toISOString().slice(0, 10))).size,
    topPlaces: wrappedTopPlaces(requests),
    topRoute: wrappedTopRoute(requests),
    timeType: time.value,
    riderType: type,
    distinctPlaces,
    rideStyle: wrappedRideStyle(trips),
    segment: wrappedSegment(requests.length, trips.length),
    rank: input.rank !== null && input.rank <= TOP_RIDERS ? input.rank : null,
    totalRiders: input.totalRiders,
    walkingKm: Math.round(km * 10) / 10,
    walkingMinutes: Math.round((km / WALKING_KMH) * 60),
  };
}

// ─── Ranking ────────────────────────────────────────────────────────────────

export interface WrappedRankRow {
  riderId: string;
  completed: number;
  spentPesewas: number;
  firstCompletedAt: Date;
}

/**
 * Top riders: most completed trips, then most spent, then the earliest first
 * completed trip (then id, so the order never wobbles). Riders with no
 * completed trip aren't ranked. Returns riderId → place (1-based).
 */
export function rankWrappedRiders(rows: readonly WrappedRankRow[]): Map<string, number> {
  const sorted = rows
    .filter((r) => r.completed > 0)
    .sort(
      (a, b) =>
        b.completed - a.completed ||
        b.spentPesewas - a.spentPesewas ||
        a.firstCompletedAt.getTime() - b.firstCompletedAt.getTime() ||
        (a.riderId < b.riderId ? -1 : a.riderId > b.riderId ? 1 : 0),
    );
  return new Map(sorted.map((r, i) => [r.riderId, i + 1]));
}

// ─── The API's answer ───────────────────────────────────────────────────────

export interface WrappedShareLinks {
  /** The card, 1080×1920 PNG. */
  imageUrl: string;
  /** A page whose preview is the card (Android shares this link). */
  pageUrl: string;
}

export type WrappedResponse =
  | { enabled: false }
  | { enabled: true; title: string; story: WrappedStory | null; share: WrappedShareLinks | null };

export interface WrappedSettingsView {
  enabled: boolean;
  /** ISO; null = up to now. */
  periodEnd: string | null;
  title: string;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

/** What's wrong with an admin's Wrapped setting, or null. */
export function wrappedSettingsProblem(input: { periodEnd: string | null; title: string }): string | null {
  const title = input.title.trim();
  if (!title) return "Enter a title.";
  if (title.length > WRAPPED_TITLE_MAX) return `The title can be at most ${WRAPPED_TITLE_MAX} characters.`;
  if (input.periodEnd !== null) {
    const end = new Date(input.periodEnd);
    if (Number.isNaN(end.getTime())) return "The period end must be a date and time.";
    if (end.getTime() <= new Date(WRAPPED_PERIOD_START).getTime()) return "The period must end after it starts (22 November 2026).";
  }
  return null;
}
