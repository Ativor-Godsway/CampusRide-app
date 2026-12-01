export class InvalidTransitionError extends Error {
  readonly entity: "Ride" | "RidePassenger";
  readonly from: string;
  readonly to: string;

  constructor(entity: "Ride" | "RidePassenger", from: string, to: string) {
    super(`Invalid ${entity} transition: ${from} -> ${to}`);
    this.name = "InvalidTransitionError";
    this.entity = entity;
    this.from = from;
    this.to = to;
  }
}

/**
 * Thrown by claimRide when the ride was already claimed by another driver
 * (or is no longer REQUESTED) by the time the conditional update ran.
 */
export class RideAlreadyClaimedError extends Error {
  readonly rideId: string;

  constructor(rideId: string) {
    super(`Ride ${rideId} is already claimed or no longer REQUESTED`);
    this.name = "RideAlreadyClaimedError";
    this.rideId = rideId;
  }
}

/**
 * Thrown by claimRide when the claiming driver already has another ride in
 * an active status (MATCHED/ARRIVED/IN_PROGRESS) — a driver may hold at most
 * one active ride at a time, mirroring ActiveRideExistsError on the rider side.
 */
export class DriverHasActiveRideError extends Error {
  readonly existingRide: { id: string };

  constructor(existingRide: { id: string }) {
    super("Driver already has an active ride");
    this.name = "DriverHasActiveRideError";
    this.existingRide = existingRide;
  }
}

/**
 * Thrown by riderDecision(SWITCH_TO_LONE) when the ride does not have
 * exactly one active passenger.
 */
/**
 * A ride-type switch (Shared <-> Ride alone) was refused: the ride is no
 * longer searching (a driver claimed it first, it was cancelled, …), or it
 * already is the requested type. Nothing was changed.
 */
export class RideSwitchNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RideSwitchNotAllowedError";
  }
}

/** A switch was refused because the car holds more than one active rider. */
export class InvalidSwitchToLoneError extends RideSwitchNotAllowedError {
  readonly activePassengerCount: number;

  constructor(activePassengerCount: number) {
    super(`Switching ride type requires exactly 1 active passenger, found ${activePassengerCount}`);
    this.name = "InvalidSwitchToLoneError";
    this.activePassengerCount = activePassengerCount;
  }
}

/**
 * Thrown by addRiderToCar/departRide when the calling driver does not own
 * (is not assigned as the driver of) the anchor ride.
 */
export class NotRideOwnerError extends Error {
  readonly rideId: string;
  readonly driverId: string;

  constructor(rideId: string, driverId: string) {
    super(`Ride ${rideId} is not owned by driver ${driverId}`);
    this.name = "NotRideOwnerError";
    this.rideId = rideId;
    this.driverId = driverId;
  }
}

/**
 * Thrown by addRiderToCar when the anchor ride is not in a fillable state
 * (must be MATCHED or ARRIVED — not yet IN_PROGRESS/COMPLETED/CANCELLED).
 */
export class RideNotFillableError extends Error {
  readonly rideId: string;
  readonly status: string;

  constructor(rideId: string, status: string) {
    super(`Ride ${rideId} is not fillable in status ${status} (must be MATCHED or ARRIVED)`);
    this.name = "RideNotFillableError";
    this.rideId = rideId;
    this.status = status;
  }
}

/** Thrown by addRiderToCar when the anchor ride has no free seats (occupancy >= 4). */
export class NoSeatsAvailableError extends Error {
  readonly rideId: string;

  constructor(rideId: string) {
    super(`Ride ${rideId} has no free seats`);
    this.name = "NoSeatsAvailableError";
    this.rideId = rideId;
  }
}

/**
 * Thrown by addRiderToCar when the request ride's pickup/dropoff zones are
 * not combinable (same-or-adjacent on both ends) with the anchor ride's.
 */
export class RidesNotCombinableError extends Error {
  readonly anchorRideId: string;
  readonly requestRideId: string;

  constructor(anchorRideId: string, requestRideId: string) {
    super(`Ride ${requestRideId} is not combinable with ride ${anchorRideId}`);
    this.name = "RidesNotCombinableError";
    this.anchorRideId = anchorRideId;
    this.requestRideId = requestRideId;
  }
}

/**
 * Thrown by addRiderToCar when the request ride is no longer an available
 * REQUESTED, unclaimed SHARED ride (already absorbed by another driver,
 * already matched, or cancelled).
 */
export class RequestRideUnavailableError extends Error {
  readonly requestRideId: string;

  constructor(requestRideId: string) {
    super(`Ride ${requestRideId} is no longer an available REQUESTED SHARED request`);
    this.name = "RequestRideUnavailableError";
    this.requestRideId = requestRideId;
  }
}

/**
 * Thrown by departRide when the ride is not ARRIVED (already departed,
 * never claimed, or cancelled).
 */
export class RideNotReadyToDepartError extends Error {
  readonly rideId: string;
  readonly status: string;

  constructor(rideId: string, status: string) {
    super(`Ride ${rideId} cannot depart from status ${status} (must be ARRIVED)`);
    this.name = "RideNotReadyToDepartError";
    this.rideId = rideId;
    this.status = status;
  }
}

/** The passenger id doesn't exist, or doesn't belong to the ride in the URL. */
export class PassengerNotFoundError extends Error {
  constructor(passengerId: string) {
    super(`Passenger ${passengerId} not found on this ride`);
    this.name = "PassengerNotFoundError";
  }
}

/**
 * A driver's "Undo" was refused (services/ride/rideService.ts
 * undoPassengerStep): too late, something later happened to the seat, or the
 * trip has ended. `code` and `message` go to the app as they are.
 */
export class UndoRefusedError extends Error {
  readonly code: "UNDO_EXPIRED" | "UNDO_TOO_LATE" | "TRIP_ENDED" | "CAR_FULL";
  constructor(code: UndoRefusedError["code"], message: string) {
    super(message);
    this.name = "UndoRefusedError";
    this.code = code;
  }
}

/**
 * "Rider didn't show" tapped before the rider has had their wait (the
 * no-show setting, 5 min by default, from the wait timer's start); null
 * `availableAt`: no wait timer was started (the driver wasn't near the pickup).
 */
export class NoShowTooEarlyError extends Error {
  readonly availableAt: Date | null;
  constructor(availableAt: Date | null) {
    super(
      availableAt
        ? `You can mark a no-show from ${availableAt.toISOString()}`
        : "You can only mark a no-show once the wait timer has started at the pickup",
    );
    this.name = "NoShowTooEarlyError";
    this.availableAt = availableAt;
  }
}

/**
 * Adding this rider to a moving car would make a rider already in it more
 * than MAX_ONBOARD_DELAY_SECONDS late. Nothing is written.
 */
export class DetourTooLongError extends Error {
  readonly delaySeconds: number;
  constructor(delaySeconds: number) {
    super(`The detour would delay riders in the car by ${Math.round(delaySeconds)} s`);
    this.name = "DetourTooLongError";
    this.delaySeconds = delaySeconds;
  }
}

/**
 * The driver has a next trip queued (services/ride/nextTrip.ts): no new
 * riders join their current car until it is done.
 */
export class NextTripQueuedError extends Error {
  constructor(public readonly driverId: string) {
    super(`Driver ${driverId} has a next trip queued`);
    this.name = "NextTripQueuedError";
  }
}
