/**
 * "Next trip" offers (2026-12-01): when every live driver is busy.
 *
 * Dispatch is unchanged: free drivers first, then cars with space (moving
 * cars first for Shared), the request board. Only when a live request has
 * NO free driver and NO car with space is it offered, as a next trip, to a
 * driver who is busy on a trip — the closest first, measured from where
 * their current trip ENDS (the last stop of their remaining route), then the
 * next closest, one at a time, for the usual offer seconds each.
 *
 * Accepted, it is queued on that driver: the request stays REQUESTED (so the
 * rider can still cancel it for free) but nobody else is offered it, and it
 * never runs out. The moment the driver's current trip ends — completed,
 * cancelled or ended early — it becomes their trip (acceptedVia
 * NEXT_TRIP_ACCEPTED_VIA) and their app goes straight to its pickup.
 *
 * Limits: one queued next trip per driver; a driver with one queued gets no
 * new riders in the current car and no further offers. Given back, or the
 * driver gone (offline, or not finished within NEXT_TRIP_MAX_QUEUE_MINUTES),
 * the request searches again as normal.
 *
 * Off unless an admin turns it on (Settings → Dispatch).
 */
import { formatCedis } from "../format/currency";
import { haversineDistanceMeters } from "../geo/distance";
import { ASSUMED_AVERAGE_SPEED_KMH, ROAD_CIRCUITY_FACTOR } from "../eta/eta";
import { STOP_DWELL_MINUTES, shortestRoute, type LatLngPoint, type MovingRoute } from "./movingCar";

/** The driver app's features header lists this when it can show a next-trip offer and a queued next trip. */
export const NEXT_TRIP_FEATURE = "next-trip";
/** Ride.acceptedVia for a request that became a driver's trip from their queue. */
export const NEXT_TRIP_ACCEPTED_VIA = "next_trip";
/**
 * A queued next trip whose driver hasn't finished their current trip after
 * this long goes back to normal search (a trip on campus takes 5–15 minutes).
 */
export const NEXT_TRIP_MAX_QUEUE_MINUTES = 30;

/** The label on the offer and the queued card. */
export const NEXT_TRIP_OFFER_TITLE = "Next trip, after you finish this one";

const road = (a: LatLngPoint, b: LatLngPoint) => haversineDistanceMeters(a, b) * ROAD_CIRCUITY_FACTOR;
const minutesFor = (meters: number) => meters / ((ASSUMED_AVERAGE_SPEED_KMH * 1000) / 60);

export interface NextTripEstimate {
  /** Where the driver's current trip ends: the last stop of its remaining route (the driver, when nothing is left). */
  tripEnd: LatLngPoint;
  /** Road metres from there to the new pickup: how busy drivers are ranked (closest first). */
  toPickupMeters: number;
  /** About when the driver reaches the new pickup: the rest of the current trip, then the drive there. */
  minutesToPickup: number;
}

/**
 * Where a busy driver's trip ends and how long until they could reach a new
 * pickup. `route` is their remaining route from where they are (pickups
 * still to do, every drop-off still to do, shortest order).
 */
export function nextTripEstimate(route: MovingRoute, pickup: LatLngPoint): NextTripEstimate {
  const best = shortestRoute(route);
  let at = route.from;
  for (const stop of best.stops) at = stop.kind === "PICKUP" ? route.pickups[stop.index]! : route.dropoffs[stop.index]!;
  const restMinutes = minutesFor(Number.isFinite(best.meters) ? best.meters : 0) + best.stops.length * STOP_DWELL_MINUTES;
  const toPickupMeters = road(at, pickup);
  return {
    tripEnd: at,
    toPickupMeters,
    minutesToPickup: Math.max(1, Math.round(restMinutes + minutesFor(toPickupMeters))),
  };
}

/** The offer, as the server sends it (`driver:next_trip_offer`) and GET /driver/next-trip lists it. */
export interface NextTripOffer {
  rideId: string;
  type: "LONE" | "SHARED";
  seats: number;
  pickupName: string;
  dropoffName: string;
  /** The campus zones, for the map (names and zones only before the trip starts, never a pin). */
  pickupZoneId: string;
  dropoffZoneId: string;
  /** The fare the rider was quoted, and the driver's share of it (pesewas). */
  farePesewas: number;
  driverSharePesewas: number;
  /** About when the driver reaches the pickup, after finishing their current trip. */
  minutesToPickup: number;
  /** The offer closes at this server time (epoch ms). */
  expiresAt: number;
}

/** A next trip this driver accepted and that starts when their current trip ends. */
export interface QueuedNextTrip {
  rideId: string;
  type: "LONE" | "SHARED";
  seats: number;
  riderFirstName: string | null;
  /**
   * The rider's phone, so the driver can call or text them as soon as they
   * accept (15 Dec: drivers had no way to reach a queued rider). Sent only
   * to the driver it is queued on, only while it is queued; null when the
   * rider's record can't be read. Optional: older servers don't send it.
   */
  riderPhone?: string | null;
  pickupName: string;
  dropoffName: string;
  farePesewas: number;
  driverSharePesewas: number;
  minutesToPickup: number;
  queuedAt: string;
}

/** GET /driver/next-trip. */
export interface NextTripState {
  offer: NextTripOffer | null;
  queued: QueuedNextTrip | null;
}

/** What `driver:next_trip_changed` says happened (the app refetches either way). */
export type NextTripChange = "QUEUED" | "STARTED" | "CANCELLED" | "RELEASED" | "OFFER_CLOSED";

export interface NextTripChangedPayload {
  rideId: string;
  change: NextTripChange;
}

/** "GH₵7 · About 9 min to pickup". */
export function nextTripOfferLine(input: { farePesewas: number; minutesToPickup: number }): string {
  return `${formatCedis(input.farePesewas)} · About ${Math.max(1, Math.round(input.minutesToPickup))} min to pickup`;
}

/** What the queued card on the trip screen says: "Next: Balme Library → Night Market · GH₵7". */
export function queuedNextTripLine(trip: { pickupName: string; dropoffName: string; farePesewas: number }): string {
  return `Next: ${trip.pickupName} → ${trip.dropoffName} · ${formatCedis(trip.farePesewas)}`;
}

/** The driver a rider's queued next trip is with: who to look for and how to reach them. */
export interface RiderNextTripDriver {
  /** First name only. */
  firstName: string;
  phone: string | null;
  carMake: string | null;
  carModel: string | null;
  carColor: string | null;
  plate: string | null;
  photoUrl: string | null;
}

/**
 * The rider's search screen while a busy driver has their request queued.
 * No minutes (15 Dec): the estimate was often far off and long numbers made
 * riders give up, so the rider is told only that the driver comes right
 * after their current drop-off. (Rider builds from before 15 Dec read a
 * `minutesToPickup` here; the server no longer sends it, so they show their
 * ordinary "Finding your driver" screen while it is queued.)
 */
export interface RiderNextTrip {
  /** Null: the driver's record couldn't be read (the screen then names nobody). */
  driver: RiderNextTripDriver | null;
}

export const NEXT_TRIP_RIDER_TITLE = "Your driver is finishing a nearby trip";

export const NEXT_TRIP_RIDER_LINE = "They'll come for you right after their current drop-off.";

export const NEXT_TRIP_RIDER_CANCEL_NOTE = "You can cancel for free until they start heading to you.";

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

function parseNextTripDriver(raw: unknown): RiderNextTripDriver | null {
  if (typeof raw !== "object" || raw === null) return null;
  const d = raw as Record<string, unknown>;
  const firstName = text(d.firstName);
  if (!firstName) return null;
  return {
    firstName,
    phone: text(d.phone),
    carMake: text(d.carMake),
    carModel: text(d.carModel),
    carColor: text(d.carColor),
    plate: text(d.plate),
    photoUrl: text(d.photoUrl),
  };
}

/** The rider's search status field, checked (null: not queued). Any minutes in it are ignored. */
export function parseRiderNextTrip(raw: unknown): RiderNextTrip | null {
  if (typeof raw !== "object" || raw === null) return null;
  return { driver: parseNextTripDriver((raw as Record<string, unknown>).driver) };
}
