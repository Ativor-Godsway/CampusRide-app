/**
 * Scheduled Shared rides (2026-11-27). Pure rules shared by the server (which
 * decides: services/scheduled), the admin site (which edits the numbers) and
 * both apps (which show slots, labels and countdowns), so they never disagree.
 *
 * - A rider books 1–3 seats on a Shared ride for an ARRIVE BY time: a slot
 *   every `slotMinutes` within service hours, today or tomorrow, closing
 *   `bookingCutoffMinutes` before it. Pickup is wherever the rider is.
 * - Bookings in one slot share a car (at most `carSeats` seats) when their
 *   pickups are close (same zone, a neighbour zone, or within
 *   `groupRadiusMeters`) and their drop-offs are the same or neighbour zones.
 * - A car with `offerNowSeats` (3) seats is offered to drivers at once; one
 *   with `offerLaterSeats` (2) at `offerLaterMinutes` (30) before; a 1-seat
 *   car becomes a live request at `soloLiveMinutes` (20) before. A car no
 *   driver accepted by `noDriverMinutes` (25) before becomes live requests.
 *   A car for TOMORROW waits: drivers see it for planning, and the same
 *   rules start on its own day (offersOpenFrom).
 * - Riders get a heads-up SCHEDULE_PICKUP_REMINDER_MINUTES (30) before the
 *   estimated pickup, once (pickupReminderStep), and the usual "be ready"
 *   reminder `riderReminderMinutes` before the pickup window.
 * - Accepted: the car is the driver's. More bookings that fit join it (up to
 *   `carSeats`). The driver leaves at "leave by" (arrive-by minus the trip,
 *   the pickups and a buffer); there the car becomes a normal Shared trip.
 * - A driver can't hold two scheduled cars less than `driverGapMinutes` apart.
 * - Cancelling is free until `freeCancelMinutes` before; later cancels and
 *   no-shows are strikes, and `strikesToBlock` strikes in `strikeWindowDays`
 *   stop the rider scheduling for `blockDays`.
 *
 * Times: Africa/Accra, which is UTC all year (service/serviceHours.ts), so a
 * slot is a plain UTC instant and "9:30" is its UTC clock.
 */
import { formatCedis } from "../format/currency";
import { haversineDistanceMeters } from "../geo/distance";
import { ASSUMED_AVERAGE_SPEED_KMH, ROAD_CIRCUITY_FACTOR } from "../eta/eta";
import { serviceStateAt, type ServiceSettings } from "../service/serviceHours";
import { seatsWord } from "./seats";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// ─── Settings ───────────────────────────────────────────────────────────────

export interface ScheduleSettings {
  /** Riders can schedule at all ("Schedule for later" shows). */
  enabled: boolean;
  /** The "Book your ride ahead" intro shows on fresh launches (rider app). */
  introEnabled: boolean;
  slotMinutes: number;
  bookingCutoffMinutes: number;
  carSeats: number;
  groupRadiusMeters: number;
  offerNowSeats: number;
  offerLaterSeats: number;
  offerLaterMinutes: number;
  soloLiveMinutes: number;
  noDriverMinutes: number;
  driverReminderMinutes: number;
  riderReminderMinutes: number;
  driverGapMinutes: number;
  freeCancelMinutes: number;
  strikesToBlock: number;
  blockDays: number;
  strikeWindowDays: number;
  pickupMinutesPerStop: number;
  leaveBufferMinutes: number;
  pickupWindowMinutes: number;
  /** A rider joins a car only if their stops add at most this much road (metres) … */
  maxExtraMeters: number;
  /** … or this much while the car is still short of `offerNowSeats` (it would go out emptier otherwise). */
  sparseExtraMeters: number;
  /** … and at most this many minutes of driving. */
  maxExtraMinutes: number;
}

export type ScheduleNumberSetting = Exclude<keyof ScheduleSettings, "enabled" | "introEnabled">;

export const DEFAULT_SCHEDULE_SETTINGS: ScheduleSettings = {
  enabled: true,
  introEnabled: true,
  slotMinutes: 10,
  bookingCutoffMinutes: 20,
  carSeats: 4,
  groupRadiusMeters: 600,
  offerNowSeats: 3,
  offerLaterSeats: 2,
  offerLaterMinutes: 30,
  soloLiveMinutes: 20,
  noDriverMinutes: 25,
  driverReminderMinutes: 10,
  riderReminderMinutes: 10,
  driverGapMinutes: 25,
  freeCancelMinutes: 30,
  strikesToBlock: 2,
  blockDays: 7,
  strikeWindowDays: 30,
  pickupMinutesPerStop: 3,
  leaveBufferMinutes: 5,
  pickupWindowMinutes: 7,
  maxExtraMeters: 1000,
  sparseExtraMeters: 1500,
  maxExtraMinutes: 5,
};

/** What each number means, in the order the admin card lists them, with its unit and bounds. */
export const SCHEDULE_SETTING_FIELDS: ReadonlyArray<{
  key: ScheduleNumberSetting;
  label: string;
  unit: "min" | "seats" | "m" | "strikes" | "days";
  min: number;
  max: number;
}> = [
  { key: "slotMinutes", label: "Arrive-by slots every", unit: "min", min: 5, max: 60 },
  { key: "bookingCutoffMinutes", label: "Booking closes before arrive-by", unit: "min", min: 5, max: 120 },
  { key: "carSeats", label: "Seats in a scheduled car", unit: "seats", min: 2, max: 4 },
  { key: "groupRadiusMeters", label: "Pickups grouped within", unit: "m", min: 100, max: 3_000 },
  { key: "offerNowSeats", label: "Offer to drivers at once from", unit: "seats", min: 2, max: 4 },
  { key: "offerLaterSeats", label: "Offer later from", unit: "seats", min: 1, max: 4 },
  { key: "offerLaterMinutes", label: "…offered this long before", unit: "min", min: 10, max: 180 },
  { key: "soloLiveMinutes", label: "1-seat car becomes live request", unit: "min", min: 5, max: 120 },
  { key: "noDriverMinutes", label: "No driver by this long before: live", unit: "min", min: 5, max: 120 },
  { key: "driverReminderMinutes", label: "Driver reminder before leave time", unit: "min", min: 1, max: 60 },
  { key: "riderReminderMinutes", label: "Rider reminder before pickup", unit: "min", min: 1, max: 60 },
  { key: "driverGapMinutes", label: "Driver's scheduled cars at least apart", unit: "min", min: 0, max: 180 },
  { key: "freeCancelMinutes", label: "Free cancel until", unit: "min", min: 0, max: 24 * 60 },
  { key: "strikesToBlock", label: "Strikes that stop scheduling", unit: "strikes", min: 1, max: 10 },
  { key: "blockDays", label: "Stopped for", unit: "days", min: 1, max: 90 },
  { key: "strikeWindowDays", label: "Strikes count for", unit: "days", min: 1, max: 365 },
  { key: "pickupMinutesPerStop", label: "Minutes per pickup (leave-by)", unit: "min", min: 1, max: 15 },
  { key: "leaveBufferMinutes", label: "Spare minutes (leave-by)", unit: "min", min: 0, max: 30 },
  { key: "pickupWindowMinutes", label: "Rider's pickup window", unit: "min", min: 3, max: 30 },
  { key: "maxExtraMeters", label: "Most extra route per added rider", unit: "m", min: 200, max: 5_000 },
  { key: "sparseExtraMeters", label: "…while the car has few riders", unit: "m", min: 200, max: 5_000 },
  { key: "maxExtraMinutes", label: "Most extra driving per added rider", unit: "min", min: 1, max: 20 },
];

/** Why these settings can't be saved, in words, or null. */
export function scheduleSettingsProblem(s: ScheduleSettings): string | null {
  if (typeof s.enabled !== "boolean" || typeof s.introEnabled !== "boolean") return "Say whether scheduling and the intro are on.";
  for (const f of SCHEDULE_SETTING_FIELDS) {
    const v = s[f.key];
    if (!Number.isInteger(v) || v < f.min || v > f.max) return `${f.label}: between ${f.min} and ${f.max} ${f.unit}.`;
  }
  if (60 % s.slotMinutes !== 0) return "Slots must divide the hour (5, 10, 15, 20, 30 or 60 minutes).";
  if (s.offerLaterSeats >= s.offerNowSeats) return "“Offer later from” must be fewer seats than “offer at once from”.";
  if (s.offerNowSeats > s.carSeats) return "“Offer at once from” can't be more than the seats in a car.";
  if (s.offerLaterMinutes <= s.noDriverMinutes) return "Cars must be offered before the “no driver” time.";
  if (s.soloLiveMinutes < s.bookingCutoffMinutes) return "A 1-seat car can't become live before booking closes.";
  if (s.noDriverMinutes < s.bookingCutoffMinutes) return "The \u201cno driver\u201d time can't be after booking closes.";
  if (s.sparseExtraMeters < s.maxExtraMeters) return "The extra route for a car with few riders can't be less than the usual limit.";
  return null;
}

/** A stored or sent value read safely: anything missing or wrong is the default. */
export function readScheduleSettings(value: Partial<Record<keyof ScheduleSettings, unknown>> | null | undefined): ScheduleSettings {
  const out: ScheduleSettings = { ...DEFAULT_SCHEDULE_SETTINGS };
  if (!value) return out;
  if (typeof value.enabled === "boolean") out.enabled = value.enabled;
  if (typeof value.introEnabled === "boolean") out.introEnabled = value.introEnabled;
  for (const f of SCHEDULE_SETTING_FIELDS) {
    const v = value[f.key];
    if (typeof v === "number" && Number.isInteger(v)) out[f.key] = v;
  }
  return out;
}

// ─── Clock words (Accra = UTC) ──────────────────────────────────────────────

/** "9:30", "1:10": a scheduled time on the Accra clock, 12-hour, no AM/PM (a slot tile's big time). */
export function scheduleTime(at: number | Date | string): string {
  const d = new Date(at);
  const h = d.getUTCHours() % 12 || 12;
  return `${h}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** "9:30 AM", "1:10 PM": a scheduled time, Accra clock (buttons, labels, notifications). */
export function scheduleClock(at: number | Date | string): string {
  return `${scheduleTime(at)} ${new Date(at).getUTCHours() < 12 ? "AM" : "PM"}`;
}

/** "9 AM", "12 PM", "1 PM": an hour in the hour strip. */
export function scheduleHourLabel(hour: number): string {
  return `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
}

/** The hour (0–23) a slot is in, Accra. */
export function scheduleHour(at: number): number {
  return new Date(at).getUTCHours();
}

/** Start (UTC ms) of the Accra day `at` falls in. */
export function scheduleDayStart(at: number): number {
  return Math.floor(at / DAY_MS) * DAY_MS;
}

/**
 * Riders schedule for today or tomorrow, never further ahead (2026-11-29;
 * today only from 2026-11-27). Old rider builds read only the "today" day.
 */
export const SCHEDULE_DAYS = ["today", "tomorrow"] as const;
export type ScheduleDay = (typeof SCHEDULE_DAYS)[number];

/** "Today" or "Tomorrow" for a slot (null: neither). */
export function scheduleDayOf(arriveBy: number, now: number): ScheduleDay | null {
  const today = scheduleDayStart(now);
  const day = scheduleDayStart(arriveBy);
  if (day === today) return "today";
  if (day === today + DAY_MS) return "tomorrow";
  return null;
}

export function scheduleDayWord(day: ScheduleDay): string {
  return day === "today" ? "Today" : "Tomorrow";
}

/** "Today 9:30", "Tomorrow 8:00". */
export function scheduleWhen(arriveBy: number, now: number): string {
  const day = scheduleDayOf(arriveBy, now);
  return `${day ? `${scheduleDayWord(day)} ` : ""}${scheduleClock(arriveBy)}`;
}

/** "8:38–8:45 AM" ("11:55 AM–12:02 PM" across noon). */
export function pickupWindowLabel(window: { start: number; end: number }): string {
  const sameHalf = new Date(window.start).getUTCHours() < 12 === new Date(window.end).getUTCHours() < 12;
  return `${sameHalf ? scheduleTime(window.start) : scheduleClock(window.start)}–${scheduleClock(window.end)}`;
}

/** "Scheduled · arrive by 9:20 AM · Today" (the confirm screen). */
export function scheduledConfirmLine(arriveBy: number, now: number): string {
  const day = scheduleDayOf(arriveBy, now);
  return `Scheduled · arrive by ${scheduleClock(arriveBy)}${day ? ` · ${scheduleDayWord(day)}` : ""}`;
}

// ─── Slots ──────────────────────────────────────────────────────────────────

export interface ScheduleSlot {
  arriveBy: number;
  /** Booking still open (until `closesAt`). */
  bookable: boolean;
  closesAt: number;
}

/** When booking for this slot closes. */
export function bookingClosesAt(arriveBy: number, s: ScheduleSettings): number {
  return arriveBy - s.bookingCutoffMinutes * MINUTE_MS;
}

/**
 * Whether riders can arrive at this time: CampusRide is open then (by its
 * hours, or an admin override), or it closes exactly then — closing at 17:00
 * means 17:00 is the last arrive-by. Drivers online don't matter.
 */
function servedAt(service: ServiceSettings, at: number): boolean {
  return serviceStateAt(service, new Date(at), 1).open || serviceStateAt(service, new Date(at - 1), 1).open;
}

/**
 * Every arrive-by slot of the Accra day starting at `dayStart`: every
 * `slotMinutes` while CampusRide is open, from the opening minute to the
 * closing minute (8:00 … 17:00 for 08:00–17:00), each marked
 * bookable until its booking closes.
 */
export function slotsForDay(dayStart: number, service: ServiceSettings, s: ScheduleSettings, now: number): ScheduleSlot[] {
  const out: ScheduleSlot[] = [];
  const step = s.slotMinutes * MINUTE_MS;
  for (let t = dayStart; t < dayStart + DAY_MS; t += step) {
    if (!servedAt(service, t)) continue;
    const closesAt = bookingClosesAt(t, s);
    out.push({ arriveBy: t, bookable: now <= closesAt, closesAt });
  }
  return out;
}

/** Today's and tomorrow's slots (Accra days; tomorrow by tomorrow's own hours, closures included). */
export function scheduleSlots(service: ServiceSettings, s: ScheduleSettings, now: number): Record<ScheduleDay, ScheduleSlot[]> {
  const today = scheduleDayStart(now);
  return { today: slotsForDay(today, service, s, now), tomorrow: slotsForDay(today + DAY_MS, service, s, now) };
}

/** "Sunday": the Accra weekday of a day. */
export function scheduleWeekday(at: number): string {
  return WEEKDAY_NAMES[new Date(at).getUTCDay()]!;
}

/** Why a day has no times at all, in friendly words (the Tomorrow switch is off then). */
export function scheduleDayClosedText(day: ScheduleDay, dayStart: number): string {
  return day === "tomorrow"
    ? `We're not running tomorrow (${scheduleWeekday(dayStart)}), so there are no times to book.`
    : "No times left today.";
}

/** Why a booking can't be made for this arrive-by time, in words, or null. */
export function slotProblem(
  arriveBy: number,
  service: ServiceSettings,
  s: ScheduleSettings,
  now: number,
  /** Joining a car that already has a driver: open until that car leaves (checked by the caller), not until the cutoff. */
  opts: { lateJoin?: boolean } = {},
): string | null {
  if (!s.enabled) return "Scheduling isn't available right now.";
  if (!Number.isFinite(arriveBy) || arriveBy % (s.slotMinutes * MINUTE_MS) !== 0) return "Choose one of the times shown.";
  if (scheduleDayOf(arriveBy, now) === null) return "You can schedule a ride for today or tomorrow.";
  if (!servedAt(service, arriveBy)) return "CampusRide isn't open at that time.";
  if (opts.lateJoin) return now < arriveBy ? null : `${scheduleClock(arriveBy)} has passed. Choose a later time or ride now.`;
  if (now > bookingClosesAt(arriveBy, s)) {
    return `Booking for ${scheduleClock(arriveBy)} has closed. Choose a later time or ride now.`;
  }
  return null;
}

// ─── Grouping ───────────────────────────────────────────────────────────────

export interface ScheduleEnd {
  zoneId: string;
  latitude?: number | null;
  longitude?: number | null;
}

export interface GroupableBooking {
  pickup: ScheduleEnd;
  dropoff: ScheduleEnd;
  seats: number;
}

/** Zone neighbours (either way round). */
export type AreNeighbours = (a: string, b: string) => boolean;

/** Neighbour test from ZoneAdjacency rows (one-way rows count both ways). */
export function neighboursFrom(pairs: ReadonlyArray<{ zoneId: string; adjacentZoneId: string }>): AreNeighbours {
  const set = new Set<string>();
  for (const p of pairs) {
    set.add(`${p.zoneId}|${p.adjacentZoneId}`);
    set.add(`${p.adjacentZoneId}|${p.zoneId}`);
  }
  return (a, b) => set.has(`${a}|${b}`);
}

function metersApart(a: ScheduleEnd, b: ScheduleEnd): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null;
  return haversineDistanceMeters({ latitude: a.latitude, longitude: a.longitude }, { latitude: b.latitude, longitude: b.longitude });
}

/** Two pickups close enough for one car: same zone, a neighbour zone, or within the radius. */
export function pickupsClose(a: ScheduleEnd, b: ScheduleEnd, neighbours: AreNeighbours, radiusMeters: number): boolean {
  if (a.zoneId === b.zoneId || neighbours(a.zoneId, b.zoneId)) return true;
  const m = metersApart(a, b);
  return m !== null && m <= radiusMeters;
}

/** Two drop-offs one car can do: the same zone or neighbour zones. */
export function dropoffsCompatible(a: ScheduleEnd, b: ScheduleEnd, neighbours: AreNeighbours): boolean {
  return a.zoneId === b.zoneId || neighbours(a.zoneId, b.zoneId);
}

/** Seats booked in a car. */
export function carSeatsBooked(bookings: ReadonlyArray<{ seats: number }>): number {
  return bookings.reduce((sum, b) => sum + b.seats, 0);
}

// ─── Stop order and the extra route a rider adds ────────────────────────────

function pointOf(e: ScheduleEnd): { latitude: number; longitude: number } | null {
  return e.latitude != null && e.longitude != null ? { latitude: e.latitude, longitude: e.longitude } : null;
}

function permutations(n: number): number[][] {
  if (n <= 1) return [Array.from({ length: n }, (_, i) => i)];
  const out: number[][] = [];
  for (const rest of permutations(n - 1)) {
    for (let i = 0; i <= rest.length; i++) out.push([...rest.slice(0, i), n - 1, ...rest.slice(i)]);
  }
  return out;
}

export interface StopPlan {
  /** Bookings in pickup order, then in drop-off order (indexes into the list given). */
  pickupOrder: number[];
  dropoffOrder: number[];
  /** Road metres (straight lines × ROAD_CIRCUITY_FACTOR) from the first pickup to the last drop-off. */
  meters: number;
}

/**
 * The best order for a car's stops: every pickup first, then every drop-off,
 * in the orders that make the shortest route (a car holds at most 4 bookings,
 * so every order is tried). Null when a stop has no exact point.
 */
export function planStops(bookings: ReadonlyArray<{ pickup: ScheduleEnd; dropoff: ScheduleEnd }>): StopPlan | null {
  const pickups = bookings.map((b) => pointOf(b.pickup));
  const dropoffs = bookings.map((b) => pointOf(b.dropoff));
  if (pickups.some((p) => !p) || dropoffs.some((p) => !p)) return null;
  if (bookings.length === 0) return { pickupOrder: [], dropoffOrder: [], meters: 0 };
  const orders = permutations(bookings.length);
  let best: StopPlan | null = null;
  for (const po of orders) {
    for (const dorder of orders) {
      const path = [...po.map((i) => pickups[i]!), ...dorder.map((i) => dropoffs[i]!)];
      let m = 0;
      for (let i = 1; i < path.length; i++) m += haversineDistanceMeters(path[i - 1]!, path[i]!);
      if (!best || m * ROAD_CIRCUITY_FACTOR < best.meters) best = { pickupOrder: po, dropoffOrder: dorder, meters: m * ROAD_CIRCUITY_FACTOR };
    }
  }
  return best;
}

/** Minutes of driving for this many road metres (ASSUMED_AVERAGE_SPEED_KMH). */
export function drivingMinutes(meters: number): number {
  return meters / ((ASSUMED_AVERAGE_SPEED_KMH * 1000) / 60);
}

/** The road a new booking adds to a car's best route (metres), or null without exact points. */
export function extraRouteMeters(car: ReadonlyArray<GroupableBooking>, candidate: GroupableBooking): number | null {
  const before = planStops(car);
  const after = planStops([...car, candidate]);
  if (!before || !after) return null;
  return Math.max(0, after.meters - before.meters);
}

/**
 * Whether this booking can join a car with these bookings — THE rule for
 * grouping, "going your way" and "Join a car" alike:
 * - a free seat for its party;
 * - its pickup close to every pickup in the car (same zone, a neighbour, or
 *   within `groupRadiusMeters`);
 * - its drop-off in the same direction: the car's best route (pickups, then
 *   drop-offs) grows by at most `maxExtraMeters` and `maxExtraMinutes` —
 *   `sparseExtraMeters` while the car is short of `offerNowSeats`, since it
 *   would otherwise leave emptier. (Pentagon → TF and Pentagon → Kwapong are
 *   opposite ends of campus: never one car.) Without exact points, the old
 *   rule: drop-offs in the same or neighbour zones.
 */
export function bookingFitsCar(
  candidate: GroupableBooking,
  car: ReadonlyArray<GroupableBooking>,
  neighbours: AreNeighbours,
  s: ScheduleSettings,
): boolean {
  if (carSeatsBooked(car) + candidate.seats > s.carSeats) return false;
  if (!car.every((b) => pickupsClose(candidate.pickup, b.pickup, neighbours, s.groupRadiusMeters))) return false;
  if (car.length === 0) return true;
  const extra = extraRouteMeters(car, candidate);
  if (extra === null) return car.every((b) => dropoffsCompatible(candidate.dropoff, b.dropoff, neighbours));
  const limit = carSeatsBooked(car) < s.offerNowSeats ? s.sparseExtraMeters : s.maxExtraMeters;
  return extra <= limit && drivingMinutes(extra) <= s.maxExtraMinutes;
}

export interface CarCandidate {
  id: string;
  /** A driver accepted it. */
  accepted: boolean;
  createdAt: number;
  bookings: ReadonlyArray<GroupableBooking>;
}

/**
 * The car a new booking joins, or null for a new car: the one the rider
 * chose ("Join Kofi's car") if it still fits; else a car with a driver
 * first, then the fullest, then the oldest.
 */
export function chooseCar<T extends CarCandidate>(
  cars: readonly T[],
  candidate: GroupableBooking,
  neighbours: AreNeighbours,
  s: ScheduleSettings,
  preferredId?: string | null,
): T | null {
  const fitting = cars.filter((c) => bookingFitsCar(candidate, c.bookings, neighbours, s));
  if (preferredId) {
    const chosen = fitting.find((c) => c.id === preferredId);
    if (chosen) return chosen;
  }
  const sorted = [...fitting].sort(
    (a, b) =>
      Number(b.accepted) - Number(a.accepted) ||
      carSeatsBooked(b.bookings) - carSeatsBooked(a.bookings) ||
      a.createdAt - b.createdAt,
  );
  return sorted[0] ?? null;
}

/**
 * After a slot's booking has closed, a rider can still JOIN a car that has a
 * driver until it leaves: a free seat, on the way (bookingFitsCar: a small
 * detour), and the extra pickup still fits before leave-by (`leaveByWithJoin`
 * at or after now).
 */
export function lateJoinFits(
  car: { leaveBy: number | null; bookings: ReadonlyArray<GroupableBooking> },
  candidate: GroupableBooking,
  neighbours: AreNeighbours,
  s: ScheduleSettings,
  now: number,
  leaveByWithJoin: number,
): boolean {
  if (car.leaveBy === null || now >= car.leaveBy) return false;
  if (!bookingFitsCar(candidate, car.bookings, neighbours, s)) return false;
  return leaveByWithJoin >= now;
}

/** "Need a ride sooner?": the chosen slot is under the cutoff away and there's no car to join. */
export function needsLiveRideInstead(arriveBy: number, now: number, s: Pick<ScheduleSettings, "bookingCutoffMinutes">, hasCarToJoin: boolean): boolean {
  return !hasCarToJoin && arriveBy - now < s.bookingCutoffMinutes * MINUTE_MS;
}

export const SCHEDULE_JOIN_HINT = "Join cars going your way. They fill faster and get confirmed sooner.";
export const SCHEDULE_SOONER_TEXT = "Need a ride sooner? Book a normal ride instead.";

// ─── Dispatch ───────────────────────────────────────────────────────────────

export type OpenCarAction =
  | { action: "WAIT" }
  | { action: "OFFER" }
  | { action: "TO_LIVE"; reason: "ONE_SEAT" | "NO_DRIVER" }
  | { action: "CANCEL" };

/** Minutes from `now` to `at` (negative once past). */
function minutesBefore(at: number, now: number): number {
  return (at - now) / MINUTE_MS;
}

/**
 * The earliest a car can be offered to drivers: the start of its own Accra
 * day (a car for tomorrow is for planning until then), or `offerLaterMinutes`
 * before it if that's earlier (a slot just after midnight).
 */
export function offersOpenFrom(arriveBy: number, s: Pick<ScheduleSettings, "offerLaterMinutes">): number {
  return Math.min(scheduleDayStart(arriveBy), arriveBy - s.offerLaterMinutes * MINUTE_MS);
}

/**
 * What happens now to a car no driver has accepted:
 * - empty: cancelled;
 * - fewer than `offerLaterSeats` (1 seat): live request at `soloLiveMinutes`;
 * - no driver by `noDriverMinutes`: live requests;
 * - `offerNowSeats` or more: offered at once; `offerLaterSeats`: at `offerLaterMinutes`;
 *   either way never before its own day (offersOpenFrom).
 */
export function openCarAction(car: { seats: number; offered: boolean }, arriveBy: number, now: number, s: ScheduleSettings): OpenCarAction {
  if (car.seats <= 0) return { action: "CANCEL" };
  const m = minutesBefore(arriveBy, now);
  if (car.seats < s.offerLaterSeats) return m <= s.soloLiveMinutes ? { action: "TO_LIVE", reason: "ONE_SEAT" } : { action: "WAIT" };
  if (m <= s.noDriverMinutes) return { action: "TO_LIVE", reason: "NO_DRIVER" };
  if (now < offersOpenFrom(arriveBy, s)) return { action: "WAIT" };
  if (!car.offered && (car.seats >= s.offerNowSeats || m <= s.offerLaterMinutes)) return { action: "OFFER" };
  return { action: "WAIT" };
}

/** When a car of this many seats is (or was) first offered to drivers; null: never (it becomes live). */
export function offerOpensAt(seats: number, arriveBy: number, s: ScheduleSettings): number | null {
  if (seats >= s.offerNowSeats) return offersOpenFrom(arriveBy, s);
  if (seats >= s.offerLaterSeats) return Math.max(offersOpenFrom(arriveBy, s), arriveBy - s.offerLaterMinutes * MINUTE_MS);
  return null;
}

/**
 * When the driver sets off: arrive-by less the trip, a few minutes per pickup
 * and spare minutes. Never earlier than `notBefore` (now, for a late join).
 */
export function leaveByFor(arriveBy: number, tripMinutes: number, pickups: number, s: ScheduleSettings, notBefore = Number.NEGATIVE_INFINITY): number {
  const minutes = Math.max(1, Math.round(tripMinutes)) + Math.max(1, pickups) * s.pickupMinutesPerStop + s.leaveBufferMinutes;
  // Whole minutes, so the shown time and the reminder agree.
  const at = Math.floor((arriveBy - minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  return Math.max(at, notBefore);
}

/** The window a rider should be ready in: from leave-by, at least `pickupWindowMinutes`, longer with many pickups. */
export function pickupWindowFor(leaveBy: number, pickups: number, s: ScheduleSettings): { start: number; end: number } {
  const minutes = Math.max(s.pickupWindowMinutes, Math.max(1, pickups) * s.pickupMinutesPerStop);
  return { start: leaveBy, end: leaveBy + minutes * MINUTE_MS };
}

/** When the rider's reminder goes ("be ready"). */
export function riderReminderAt(window: { start: number }, s: ScheduleSettings): number {
  return window.start - s.riderReminderMinutes * MINUTE_MS;
}

/** The rider's heads-up comes this long before the estimated pickup (2026-11-29, fixed). */
export const SCHEDULE_PICKUP_REMINDER_MINUTES = 30;

/**
 * The 30-minute heads-up for one booking, at `now`:
 * - "skip": booked less than 30 minutes before pickup, or pickup has passed
 *   (never sent: it would come too late to help);
 * - "send": it's due (the caller claims it once, in the database);
 * - "wait": not yet.
 */
export function pickupReminderStep(pickupAt: number, bookedAt: number, now: number): "send" | "wait" | "skip" {
  const due = pickupAt - SCHEDULE_PICKUP_REMINDER_MINUTES * MINUTE_MS;
  if (bookedAt > due || now >= pickupAt) return "skip";
  return now >= due ? "send" : "wait";
}

/** The heads-up's words: "Your CampusRide is coming at 8:38 AM. Be ready at your pickup 👍". */
export function pickupReminderText(pickupAt: number): { title: string; body: string } {
  return { title: "Scheduled ride", body: `Your CampusRide is coming at ${scheduleClock(pickupAt)}. Be ready at your pickup 👍` };
}

/** The estimated pickup for a rider alone in a car (the confirm screen): arrive-by less the trip, one pickup and the spare minutes. */
export function pickupLeadMinutes(tripMinutes: number, s: Pick<ScheduleSettings, "pickupMinutesPerStop" | "leaveBufferMinutes">): number {
  return Math.max(1, Math.round(tripMinutes)) + s.pickupMinutesPerStop + s.leaveBufferMinutes;
}

/** "Pickup around 8:38 AM. We'll remind you 30 min before." */
export function pickupAroundText(pickupAt: number): string {
  return `Pickup around ${scheduleClock(pickupAt)}. We'll remind you ${SCHEDULE_PICKUP_REMINDER_MINUTES} min before.`;
}

/** When the driver's reminder goes ("leave in 10 minutes"). */
export function driverReminderAt(leaveBy: number, s: ScheduleSettings): number {
  return leaveBy - s.driverReminderMinutes * MINUTE_MS;
}

/** A driver's scheduled cars must be at least `driverGapMinutes` apart: true when this one is too close to one they hold. */
export function scheduleOverlaps(arriveBy: number, held: readonly number[], s: ScheduleSettings): boolean {
  return held.some((other) => Math.abs(other - arriveBy) < s.driverGapMinutes * MINUTE_MS);
}

export function scheduleOverlapText(s: ScheduleSettings): string {
  return `You already have a scheduled trip within ${s.driverGapMinutes} minutes of this one.`;
}

// ─── Cancels and strikes ────────────────────────────────────────────────────

/** Until when cancelling is free. */
export function freeCancelUntil(arriveBy: number, s: ScheduleSettings): number {
  return arriveBy - s.freeCancelMinutes * MINUTE_MS;
}

export function cancelIsFree(arriveBy: number, now: number, s: ScheduleSettings): boolean {
  return now <= freeCancelUntil(arriveBy, s);
}

/** "Free to cancel until 8:50 AM", "… until 8:50 AM tomorrow". */
export function freeCancelText(until: number, now: number): string {
  return `Free to cancel until ${scheduleClock(until)}${scheduleDayOf(until, now) === "tomorrow" ? " tomorrow" : ""}`;
}

/** The rule after the free time, in friendly words. */
export function strikeRuleText(s: Pick<ScheduleSettings, "strikesToBlock" | "blockDays">): string {
  return `After that, cancelling or missing your pickup counts as a strike. ${s.strikesToBlock} strikes pause scheduling for ${s.blockDays} days.`;
}

/** True when a rider with this many strikes (in the window, since any last block) is stopped from scheduling. */
export function strikesBlock(strikes: number, s: ScheduleSettings): boolean {
  return strikes >= s.strikesToBlock;
}

/** The earliest strike that still counts: in the window, and after the last block began. */
export function strikesCountFrom(now: number, s: ScheduleSettings, lastBlockAt: number | null): number {
  return Math.max(now - s.strikeWindowDays * DAY_MS, lastBlockAt ?? Number.NEGATIVE_INFINITY);
}

export function scheduleBlockUntil(now: number, s: ScheduleSettings): number {
  return now + s.blockDays * DAY_MS;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Thu 4 Dec, 9:30" (Accra). */
export function scheduleDateWords(at: number): string {
  const d = new Date(at);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${scheduleClock(at)}`;
}

/** What a stopped rider is told (the schedule screen and a refused booking). */
export function scheduleBlockedText(until: number, s: Pick<ScheduleSettings, "strikesToBlock">): string {
  return `You can't schedule rides until ${scheduleDateWords(until)}, after ${s.strikesToBlock} late cancels or missed pickups. You can still ride now.`;
}

/** The cancel sheet's warning: free, or a strike (and whether it stops scheduling). */
export function scheduleCancelText(arriveBy: number, now: number, s: ScheduleSettings, strikesSoFar: number): string {
  if (cancelIsFree(arriveBy, now, s)) return "Cancelling is free.";
  const last = strikesBlock(strikesSoFar + 1, s);
  return last
    ? `It's less than ${s.freeCancelMinutes} minutes to go, so this counts as a strike and you won't be able to schedule for ${s.blockDays} days.`
    : `It's less than ${s.freeCancelMinutes} minutes to go, so this counts as a strike. ${s.strikesToBlock} strikes stop scheduling for ${s.blockDays} days.`;
}

// ─── Words ──────────────────────────────────────────────────────────────────

export const SCHEDULE_FINDING_NOW_TEXT = "We're finding you a driver now";
export const SCHEDULE_NEW_DRIVER_TEXT = "Finding you a new driver";

/** The offer drivers see: "Scheduled · 9:30 · 3 seats · GH₵21". */
export function scheduledOfferLabel(arriveBy: number, seats: number, farePesewas: number): string {
  return `Scheduled · ${scheduleClock(arriveBy)} · ${seatsWord(seats)} · ${formatCedis(farePesewas)}`;
}

/** "Join Kofi's car · 1 seat left". */
export function joinCarLabel(driverFirstName: string, seatsLeft: number): string {
  return `Join ${driverFirstName}'s car · ${seatsWord(seatsLeft)} left`;
}

/** "9:00 · 2 going". */
export function goingLabel(arriveBy: number, going: number): string {
  return `${scheduleClock(arriveBy)} · ${going} going`;
}

/** The main button: "Reserve seat · 9:00 · GH₵7", "Reserve 2 seats · 9:00 · GH₵14". */
export function reserveButtonLabel(arriveBy: number, seats: number, farePesewas: number): string {
  const what = seats > 1 ? `Reserve ${seats} seats` : "Reserve seat";
  return `${what} · ${scheduleClock(arriveBy)} · ${formatCedis(farePesewas)}`;
}

/** "3 of 4 seats filled". */
export function seatsFilledLabel(taken: number, capacity: number): string {
  return `${Math.min(taken, capacity)} of ${capacity} seats filled`;
}

export const SCHEDULED_BOOKING_STATES = ["WAITING_FOR_RIDERS", "CAR_CONFIRMED", "DRIVER_ON_THE_WAY", "FINDING_DRIVER"] as const;
export type ScheduledBookingState = (typeof SCHEDULED_BOOKING_STATES)[number];

export const SCHEDULED_STATE_LABELS: Record<ScheduledBookingState, string> = {
  WAITING_FOR_RIDERS: "Waiting for riders",
  CAR_CONFIRMED: "Car confirmed",
  DRIVER_ON_THE_WAY: "Driver on the way",
  FINDING_DRIVER: SCHEDULE_FINDING_NOW_TEXT,
};

/** "Leave by 8:38". */
export function leaveByLabel(leaveBy: number): string {
  return `Leave by ${scheduleClock(leaveBy)}`;
}

// ─── Wire shapes ────────────────────────────────────────────────────────────

export const SCHEDULE_PATHS = {
  /** POST: slots and cars going the rider's way for a trip (body: ends + seats). */
  options: "/rides/scheduled/options",
  /** POST: book; GET …/mine: the rider's upcoming booking. */
  book: "/rides/scheduled",
  mine: "/rides/scheduled/mine",
  /** POST …/:id/cancel, …/:id/coming. */
  booking: (id: string) => `/rides/scheduled/${encodeURIComponent(id)}`,
  /** GET: the driver's Schedule tab. */
  driver: "/driver/scheduled",
  /** POST …/:id/accept, …/:id/cancel. */
  driverCar: (id: string) => `/driver/scheduled/${encodeURIComponent(id)}`,
} as const;

/** Socket events: to a driver (an offer, their Schedule tab changed) and to a rider (their booking changed). */
export const SCHEDULE_EVENTS = {
  OFFER: "driver:scheduled_offer",
  DRIVER_CHANGED: "driver:schedule_changed",
  RIDER_CHANGED: "rider:schedule_changed",
} as const;

/** Notification action on the rider's reminder ("I'm coming"), and its category. */
export const SCHEDULE_REMINDER_CATEGORY = "scheduled-reminder";
export const SCHEDULE_COMING_ACTION = "coming";

export const SCHEDULE_ACCEPTED_VIA = ["POPUP", "BOARD", "SCHEDULE"] as const;
export type ScheduleAcceptedVia = (typeof SCHEDULE_ACCEPTED_VIA)[number];

export interface ScheduleSlotView {
  /** ISO time. */
  arriveBy: string;
  bookable: boolean;
  /** Seats already booked in cars going the rider's way with room for them. */
  going: number;
  /** A car with a driver the rider can join, if any. */
  join: { carId: string; driverFirstName: string; seatsLeft: number } | null;
}

export interface ScheduleOptions {
  enabled: boolean;
  /** Stopped from scheduling until then (ISO), with the words to show. */
  blockedUntil: string | null;
  blockedText: string | null;
  /** `closedText`: why the day has no times at all (tomorrow isn't an operating day), else null. */
  days: Array<{ day: ScheduleDay; slots: ScheduleSlotView[]; closedText?: string | null }>;
  /** The price for 1, 2 and 3 seats on this trip (same as now). */
  sharedBySeats: [number, number, number];
  farTrip: boolean;
  settings: Pick<ScheduleSettings, "slotMinutes" | "bookingCutoffMinutes" | "freeCancelMinutes" | "carSeats"> &
    Partial<Pick<ScheduleSettings, "strikesToBlock" | "blockDays">>;
  /** Minutes from pickup to arrive-by for this trip alone (pickup ≈ arrive-by − this). Missing from older servers. */
  pickupLeadMinutes?: number;
  serverTime: string;
}

export interface ScheduledBookingView {
  id: string;
  carId: string;
  arriveBy: string;
  status: "BOOKED" | "STARTED" | "LIVE" | "CANCELLED";
  state: ScheduledBookingState;
  seats: number;
  farePesewas: number;
  carSeatsTaken: number;
  carSeats: number;
  pickupLabel: string;
  dropoffLabel: string;
  driver: { firstName: string; carColor: string | null; carMake: string | null; carModel: string | null; plate: string | null; photoUrl: string | null } | null;
  pickupWindow: { start: string; end: string } | null;
  freeCancelUntil: string;
  /** The estimated pickup (ISO): the driver's leave-by once accepted, else worked out from the car. Missing from older servers. */
  pickupAround?: string | null;
  coming: boolean;
  /** The trip or live request it became (open it to track the driver). */
  rideId: string | null;
  serverTime: string;
}

export interface DriverScheduledRider {
  firstName: string;
  seats: number;
  pickupLabel: string;
  dropoffLabel: string;
  coming: boolean;
  /** To call them (the driver's own accepted cars only, like a trip's riders). */
  phone: string | null;
}

export interface DriverScheduledCarView {
  carId: string;
  arriveBy: string;
  leaveBy: string | null;
  status: "OPEN" | "ACCEPTED" | "STARTED";
  seats: number;
  carSeats: number;
  farePesewas: number;
  driverSharePesewas: number;
  pickupArea: string;
  dropoffArea: string;
  label: string;
  /** This driver holds it. */
  mine: boolean;
  /** This driver gave it back and may take it again (the button says "Take it back"). Missing from older servers. */
  takeBack?: boolean;
  canAccept: boolean;
  /** Why not, in words. */
  note: string | null;
  /** Riders in pickup order (own cars only: first names, place names and phone, never pins). */
  riders: DriverScheduledRider[];
  /** Drop-off place names in drop-off order (own cars only). */
  dropoffOrder: string[];
  /** The car's route: stops and road metres (pickups, then drop-offs), when known. */
  route: { pickups: number; dropoffs: number; meters: number } | null;
  rideId: string | null;
}

export interface DriverScheduleResponse {
  online: boolean;
  mine: DriverScheduledCarView[];
  open: DriverScheduledCarView[];
  /** Tomorrow's booked cars, for planning: not open to drivers until that day. Missing from older servers. */
  tomorrow?: DriverScheduledCarView[];
  serverTime: string;
}

/** The driver's Schedule tab, by Accra day: their trips and open cars today; tomorrow's (any kind) under Tomorrow. */
export function driverScheduleDays(data: DriverScheduleResponse): {
  today: { mine: DriverScheduledCarView[]; open: DriverScheduledCarView[] };
  tomorrow: DriverScheduledCarView[];
} {
  const now = Date.parse(data.serverTime) || Date.now();
  const isTomorrow = (c: DriverScheduledCarView) => scheduleDayOf(Date.parse(c.arriveBy), now) === "tomorrow";
  const byTime = (a: DriverScheduledCarView, b: DriverScheduledCarView) => a.arriveBy.localeCompare(b.arriveBy);
  return {
    today: { mine: data.mine.filter((c) => !isTomorrow(c)), open: data.open.filter((c) => !isTomorrow(c)) },
    tomorrow: [...data.mine.filter(isTomorrow), ...data.open.filter(isTomorrow), ...(data.tomorrow ?? [])].sort(byTime),
  };
}

/** A given-back car's note on the driver's card. */
export const SCHEDULE_TAKE_BACK_NOTE = "You gave this trip back. You can take it again while no other driver has it.";

/** A tomorrow car's note on the driver's card. */
export const SCHEDULE_TOMORROW_NOTE = "For planning. Opens to drivers tomorrow.";

// ─── The rider app's "Book your ride ahead" intro ───────────────────────────

/** The intro stops showing this many days after it first showed. */
export const SCHEDULE_INTRO_DAYS = 5;

/**
 * Whether the intro shows on this launch: a FRESH launch only (not a return
 * from the background), at most once per launch, while the server allows it
 * (scheduling and the admin switch on, the rider has never booked a
 * scheduled ride), the rider hasn't tapped "Don't show again", and it's
 * under SCHEDULE_INTRO_DAYS since it first showed.
 */
export function shouldShowScheduleIntro(input: {
  serverShow: boolean;
  freshLaunch: boolean;
  shownThisLaunch: boolean;
  dismissedForever: boolean;
  firstShownAt: number | null;
  now: number;
}): boolean {
  if (!input.serverShow || !input.freshLaunch || input.shownThisLaunch || input.dismissedForever) return false;
  return input.firstShownAt === null || input.now - input.firstShownAt < SCHEDULE_INTRO_DAYS * DAY_MS;
}

export const SCHEDULE_INTRO_STEPS = [
  { key: "ahead", title: "Schedule ahead", body: "Pick the time you need to be there, today or tomorrow." },
  { key: "join", title: "Join a car going your way", body: "Share with students heading the same way. From GH₵7." },
  { key: "ontime", title: "Picked up on time", body: "Your driver is confirmed early, and we remind you before pickup." },
] as const;

// ─── The schedule screen ────────────────────────────────────────────────────

/** The hours (0–23) that still have a slot to show: a slot not yet past. */
export function scheduleHours(slots: readonly ScheduleSlotView[], now: number): number[] {
  const hours = new Set<number>();
  for (const s of slots) {
    const at = Date.parse(s.arriveBy);
    if (at > now) hours.add(scheduleHour(at));
  }
  return [...hours].sort((a, b) => a - b);
}

/** The slots of one hour (6 for 10-minute slots), past ones included so the grid keeps its shape. */
export function slotsInHour(slots: readonly ScheduleSlotView[], hour: number): ScheduleSlotView[] {
  return slots.filter((s) => scheduleHour(Date.parse(s.arriveBy)) === hour);
}

export interface JoinChip {
  arriveBy: string;
  label: string;
  carId: string | null;
}

/**
 * "Join a car" chips: bookable slots with people going the rider's way —
 * cars with a driver first ("Join Kofi's car · 1 seat left"), then the rest
 * by time ("9:00 · 2 going"). At most `limit`.
 */
export function joinChips(slots: readonly ScheduleSlotView[], limit = 6): JoinChip[] {
  const open = slots.filter((s) => s.bookable && (s.join || s.going > 0));
  const withDriver = open.filter((s) => s.join);
  const rest = open.filter((s) => !s.join);
  return [...withDriver, ...rest].slice(0, limit).map((s) => ({
    arriveBy: s.arriveBy,
    carId: s.join?.carId ?? null,
    label: s.join ? `${scheduleClock(s.arriveBy)} · ${joinCarLabel(s.join.driverFirstName, s.join.seatsLeft)}` : goingLabel(Date.parse(s.arriveBy), s.going),
  }));
}

/** The first slot to show selected: the first chip, else the first bookable slot. */
export function firstChoice(slots: readonly ScheduleSlotView[]): ScheduleSlotView | null {
  return slots.find((s) => s.bookable && s.join) ?? slots.find((s) => s.bookable && s.going > 0) ?? slots.find((s) => s.bookable) ?? null;
}

/** A slot tile's second line: "Join Kofi's car · 1 seat left", "2 going your way", or null. */
export function slotTileLine(slot: Pick<ScheduleSlotView, "going" | "join">): string | null {
  if (slot.join) return joinCarLabel(slot.join.driverFirstName, slot.join.seatsLeft);
  return slot.going > 0 ? `${slot.going} going your way` : null;
}

/** The slots a rider can pick: still to come and bookable (the server marks a late join into a car with a driver bookable). */
export function pickableSlots(slots: readonly ScheduleSlotView[], now: number): ScheduleSlotView[] {
  return slots.filter((s) => s.bookable && Date.parse(s.arriveBy) > now);
}

/** One drop-off line for a driver's car when every rider goes to the same place, else null (show it per rider). */
export function sharedDropoff(riders: ReadonlyArray<{ dropoffLabel: string }>): string | null {
  const labels = new Set(riders.map((r) => r.dropoffLabel));
  return labels.size === 1 ? [...labels][0]! : null;
}
