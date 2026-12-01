import type { RideSearchStatus } from "../rides/searchStatus";
import type { PassengerStatus, PaymentMethod, PaymentStatus, RideCancelReason, RideStatus, RideType } from "./ride";

/**
 * Real-time event contract for rider-facing ride tracking (Phase 5c).
 * The real driver app (Phase 6) and the dev-only mock driver
 * (apps/server/src/dev/mockDriver.ts) both emit exactly these events on the
 * `ride:{rideId}` room, so the rider app never needs to know which one is
 * driving the ride.
 */
export const RIDE_EVENTS = {
  DRIVER_ASSIGNED: "ride:driver_assigned",
  DRIVER_LOCATION: "ride:driver_location",
  STATUS: "ride:status",
  COMPLETED: "ride:completed",
  PASSENGER_STATUS: "ride:passenger_status",
  CAR_NOTICE: "ride:car_notice",
  /** This rider's road ETA, worked out by the server (to their own room only). */
  ETA: "ride:eta",
  /** What the search for a driver is doing (rides/searchStatus.ts), to the rider's own room only. */
  SEARCH_STATUS: "ride:search_status",
} as const;

export type RideServerEvent = (typeof RIDE_EVENTS)[keyof typeof RIDE_EVENTS];

export interface DriverAssignedPayload {
  rideId: string;
  driverId: string;
  name: string;
  /**
   * Driver's phone, so a matched rider can call them at pickup (Phase 4).
   * Null once the ride has been finished for more than 24h — the trip that
   * justified sharing the number is over. Optional so older cached/broadcast
   * payloads without it stay valid.
   */
  phone?: string | null;
  carMake: string | null;
  carModel: string | null;
  carColor: string | null;
  plate: string | null;
  /** Average of the driver's past ratings, or null if they have none yet. */
  rating: number | null;
  /** Cloudinary avatar URL, or null if the driver hasn't uploaded a photo. Optional so older/broadcast payloads without it stay valid. */
  photoUrl?: string | null;
}

export interface DriverLocationPayload {
  rideId: string;
  lat: number;
  lng: number;
  ts: number;
}

export interface RideStatusPayload {
  rideId: string;
  status: RideStatus;
  /**
   * Sent with CANCELLED when the ride was closed because its rider was added
   * to another driver's car: the app follows `mergedIntoRideId` to that car
   * instead of showing "Ride cancelled". Absent on every other status event.
   */
  cancelReason?: RideCancelReason;
  mergedIntoRideId?: string;
  /**
   * With REQUESTED when the driver had to cancel and the ride is searching
   * again for another (services/ride/cancels.ts). Absent otherwise.
   */
  driverCancelled?: boolean;
}

export interface RideCompletedFareSummary {
  /** This rider's frozen fare for the ride, in integer pesewas. */
  yourFarePesewas: number;
  /** Total fare collected across all passengers, in integer pesewas. */
  totalFarePesewas: number;
  paymentMethod: PaymentMethod;
  /** Moolre collection status for this rider (PENDING until webhook confirms). */
  paymentStatus: PaymentStatus;
}

/**
 * "Your trip is complete", to one rider's own room. On a Shared trip it is
 * sent when THAT rider is dropped off, while the car may still be carrying
 * others (`rideId` is the car's ride, which only completes after the last
 * drop-off), and again to every rider when the whole ride completes.
 */
export interface RideCompletedPayload {
  rideId: string;
  fareSummary: RideCompletedFareSummary;
}

/**
 * Per-passenger lifecycle update (Phase 6b-3) — sent ONLY to the affected
 * rider's personal room (`emitToRider`), never broadcast to the whole ride
 * room, so other passengers on the same SHARED ride never see it.
 */
export interface PassengerStatusPayload {
  rideId: string;
  ridePassengerId: string;
  riderId: string;
  status: PassengerStatus;
  /**
   * With CANCELLED when the driver had to cancel and the rider's request is
   * searching again on a new ride (services/ride/cancels.ts): the app
   * follows it. Absent otherwise, and from older servers.
   */
  rebookedRideId?: string;
  /** With CANCELLED: who cancelled this seat, when it wasn't the rider. Absent from older servers. */
  cancelledBy?: "driver" | "admin";
}

/**
 * A short note to a rider already in the car about a change to the trip,
 * e.g. "Picking up 1 more rider on the way · ~3 min". Sent to that rider's
 * personal room only (`emitToRider`).
 */
export interface CarNoticePayload {
  rideId: string;
  message: string;
  /** How much later they'll reach their drop-off, in whole minutes. */
  delayMinutes: number;
}

export interface RideServerEventPayloads {
  "ride:driver_assigned": DriverAssignedPayload;
  "ride:driver_location": DriverLocationPayload;
  "ride:status": RideStatusPayload;
  "ride:completed": RideCompletedPayload;
  "ride:passenger_status": PassengerStatusPayload;
  "ride:car_notice": CarNoticePayload;
  "ride:eta": RideEtaPayload;
  "ride:search_status": RideSearchStatus;
}

/**
 * How long until the car reaches this rider's pickup (`toward: "pickup"`,
 * still waiting) or their drop-off (on board), on campus roads, from the
 * driver's latest position (services/ride/riderEta.ts). Sent to the rider's
 * own room, at most every 10 s per ride.
 */
export interface RideEtaPayload {
  rideId: string;
  toward: "pickup" | "dropoff";
  seconds: number;
  /** When it was worked out (epoch ms). */
  at: number;
}

/** Client -> server events: subscribe/unsubscribe to a ride's room. */
export const RIDE_CLIENT_EVENTS = {
  SUBSCRIBE: "ride:subscribe",
  UNSUBSCRIBE: "ride:unsubscribe",
} as const;

export type RideClientEvent = (typeof RIDE_CLIENT_EVENTS)[keyof typeof RIDE_CLIENT_EVENTS];

// ─── Driver ──────────────────────────────────────────────────────────────────

/** Server → driver events emitted to the driver's personal socket room. */
export const DRIVER_EVENTS = {
  RIDE_BROADCAST: "ride:broadcast",
  /**
   * A rider was auto-added to this driver's car (rides/movingCar.ts): the
   * trip screen's "Rider added" banner with Undo. Payload: RiderAddedPayload.
   * Older apps never get auto-added riders (they don't send the feature).
   */
  RIDER_ADDED: "driver:rider_added",
  /** A request offered to this driver was taken, cancelled or expired: drop it from the offer queue. */
  OFFER_CLOSED: "ride:offer_closed",
  /**
   * A seat in this driver's car changed (a drop-off, a cancel, an undo, a
   * rider added, the trip ended): refetch the requests lists now. No payload.
   */
  REQUESTS_CHANGED: "driver:requests_changed",
  /**
   * The request board (2026-11-25): a request appeared, or changed type,
   * somewhere on campus — refetch the board. Sent to every online driver;
   * removals come as OFFER_CLOSED. No payload. Older apps ignore it.
   */
  BOARD_CHANGED: "driver:board_changed",
  /**
   * Next trip (rides/nextTrip.ts): a request offered to this busy driver as
   * their next trip. Payload: NextTripOffer. Only apps that send the
   * "next-trip" feature get it.
   */
  NEXT_TRIP_OFFER: "driver:next_trip_offer",
  /**
   * This driver's next trip changed: queued, started (their trip now), the
   * rider cancelled it, it went back to search, or the offer closed.
   * Payload: NextTripChangedPayload. Refetch GET /driver/next-trip.
   */
  NEXT_TRIP_CHANGED: "driver:next_trip_changed",
} as const;

/** Sent to the drivers a request was offered to when it stops being available. */
export interface OfferClosedPayload {
  rideId: string;
  reason: "TAKEN" | "CANCELLED" | "EXPIRED";
}

export type DriverServerEvent = (typeof DRIVER_EVENTS)[keyof typeof DRIVER_EVENTS];

/** Payload emitted to eligible drivers when a new ride enters REQUESTED. */
export interface RideBroadcastPayload {
  rideId: string;
  pickupZoneName: string;
  dropoffZoneName: string;
  /**
   * Where the rider asked to go, by NAME ("Night Market"; the zone name for
   * a ride booked without pins). Never coordinates: the driver hasn't
   * accepted yet. Optional: absent from servers older than exact pins.
   */
  pickupPlaceName?: string;
  dropoffPlaceName?: string;
  type: RideType;
  /**
   * Seats the booking takes (Shared 1–3) or people in it (Ride alone 1–4),
   * rides/seats.ts. Absent from older servers: 1.
   */
  seats?: number;
  /** Total locked fare for the ride in integer pesewas. */
  farePesewas: number;
  /** Driver's 85% share in integer pesewas. */
  driverSharePesewas: number;
  /** Unix ms timestamp when the request's search window (admin setting, 7 min by default) ends. */
  expiresAt: number;
  /**
   * Fill moving cars first: offered to this driver ONLY, as their car is on
   * the way (until `until`, unix ms), adding about `extraMinutes`. Absent
   * otherwise and from older servers.
   */
  movingCar?: { until: number; extraMinutes: number };
}

/** driver:rider_added (DRIVER_EVENTS.RIDER_ADDED). */
export interface RiderAddedPayload {
  rideId: string;
  passengerId: string;
  /** "Rider added · Ama · Pentagon Block C · 2 seats · +GH₵14 · +3 min". */
  text: string;
  firstName: string;
  pickupLabel: string;
  dropoffLabel: string;
  seats: number;
  farePesewas: number;
  extraMinutes: number;
  /** Undo until (unix ms). */
  undoUntil: number;
}

/** Driver → server events. */
export const DRIVER_CLIENT_EVENTS = {
  /** Driver streams their GPS location during an active ride. */
  LOCATION_UPDATE: "driver:location",
  /**
   * An online driver without a trip sends their GPS location, so riders'
   * Home maps can show the car (rides/nearbyCars). Kept in the server's
   * memory only; never relayed to anyone as it is.
   */
  POSITION_UPDATE: "driver:position",
  /**
   * The driver app is in front or in the background: sent on every
   * (re)connect and app state change, with an acknowledgement
   * (DriverPresenceAnswer). Counts as hearing from the app, like a position
   * or the connection's heartbeat (driver/liveness).
   */
  PRESENCE: "driver:presence",
} as const;

export type DriverClientEvent = (typeof DRIVER_CLIENT_EVENTS)[keyof typeof DRIVER_CLIENT_EVENTS];

/** DRIVER_CLIENT_EVENTS.PRESENCE. */
export interface DriverPresencePayload {
  state: "foreground" | "background";
}

/** The server's answer to DRIVER_CLIENT_EVENTS.PRESENCE. */
export interface DriverPresenceAnswer {
  /** The server took this driver offline after losing touch with the phone (the app should show offline). */
  takenOffline: boolean;
  /**
   * When it did (ISO), so the app tells the driver once per time it happened.
   * Servers before 2026-11-24 don't send it.
   */
  takenOfflineAt?: string | null;
}

/** Payload sent driver→server while online without a trip (DRIVER_CLIENT_EVENTS.POSITION_UPDATE). */
export interface DriverPositionUpdatePayload {
  lat: number;
  lng: number;
}

/** Payload sent driver→server on every location ping during an active ride. */
export interface DriverLocationUpdatePayload {
  rideId: string;
  lat: number;
  lng: number;
}
