import type { PrismaClient, Prisma } from "@prisma/client";
import { notInHeadStartSql } from "./movingHeadStart";
import { PRICING, seatsTaken, type RidePinFields } from "@rida/shared";
import {
  NextTripQueuedError,
  NoSeatsAvailableError,
  NotRideOwnerError,
  RequestRideUnavailableError,
  RideNotFillableError,
  RideNotReadyToDepartError,
} from "./errors";
import type { Ride, RidePassenger } from "@prisma/client";
import { applyRideTransition, joinLoadedSharedRideTx } from "./rideService";
import { currentSeatFare } from "./fares";

/**
 * `maxWait` (time allowed to acquire a pooled connection before the
 * transaction can even start) defaults to 2s, which is too tight when two
 * concurrent addRiderToCar calls compete for connections against Neon's
 * pool — raise it so both can queue and start; the atomic conditional
 * updateMany inside still arbitrates the actual race.
 */
const TX_OPTIONS = { timeout: 20000, maxWait: 10000 } as const;

export type RideWithPassengers = Prisma.RideGetPayload<{ include: { passengers: true } }>;

/** Car statuses a rider may be added in. IN_PROGRESS since 2026-10-02 (sketch 6). */
export const FILLABLE_STATUSES = ["MATCHED", "ARRIVED", "IN_PROGRESS"] as const;

/** A request about to be added, as the detour check sees it (pins null for a request without them). */
export interface AddCandidate extends RidePinFields {
  riderId: string;
  pickupZoneId: string;
  dropoffZoneId: string;
  /** The fare on the rider's own request (services/ride/fares): it comes with them. */
  quotedFare: number;
  /** Seats the booking takes (the request's occupancy; 1 from older apps). */
  seats: number;
}

export interface AddRiderOptions {
  /**
   * Called inside the transaction, with the car locked, before anything is
   * kept. Throw (e.g. DetourTooLongError) to refuse: the whole transaction
   * rolls back, including the absorbed request.
   */
  checkCar?: (car: { anchor: Ride; passengers: readonly RidePassenger[]; candidate: AddCandidate }) => void;
  /** Where the driver took it from (Ride.acceptedVia: POPUP, LIST, BOARD; AUTO: auto-added), kept on the request. */
  acceptedVia?: AcceptedVia | "AUTO" | null;
}

/** How a driver took a request (Ride.acceptedVia), for analysis. */
export const ACCEPTED_VIA = ["POPUP", "LIST", "BOARD"] as const;
export type AcceptedVia = (typeof ACCEPTED_VIA)[number];

/**
 * "Fill the car": a driver pulls a still-pending SHARED request into their
 * claimed car — before departure (MATCHED/ARRIVED) and, since 2026-10-02,
 * also while driving (IN_PROGRESS).
 *
 * Merge representation: the absorbed `requestRide` is closed (CANCELLED,
 * cancelReason MERGED_INTO_ANOTHER_RIDE, mergedIntoRideId = anchorRideId);
 * its rider joins the anchor ride as a WAITING RidePassenger. The anchor's
 * passenger list stays the single source of truth for "who is in this car
 * and what they pay"; mergedIntoRideId is the audit trail.
 *
 * One transaction, no torn state:
 * 1. Lock the anchor ride (FOR UPDATE) and read its passengers.
 * 2. Absorb the request with one conditional UPDATE that only one caller
 *    can win (status REQUESTED, unclaimed, SHARED) — the atomic-claim pattern.
 * 3. Check the car can take them: owned by this driver, in a fillable
 *    status, a free seat counted from riders actually in the car, and the
 *    caller's checkCar (the detour limit for a moving car). Any refusal
 *    throws and rolls the absorb back.
 * 4. Add the rider. Before departure the usual downward-only fare ratchet
 *    runs; once IN_PROGRESS, fares are frozen (departure is still exactly
 *    where that happens), so existing riders' locked fares are not touched
 *    at all and the new rider gets the flat shared fare.
 *
 * The ride's own status never changes here: a car that is IN_PROGRESS stays
 * IN_PROGRESS (departedAt untouched) and the new rider goes WAITING →
 * ARRIVED → PICKED_UP → DROPPED_OFF through the per-passenger actions.
 *
 * Throws (nothing kept):
 * - NotRideOwnerError: someone else's car
 * - RideNotFillableError: car not MATCHED/ARRIVED/IN_PROGRESS
 * - NoSeatsAvailableError: 4 riders already in the car, or fewer seats left
 *   than the request asks for
 * - RequestRideUnavailableError: request no longer open
 * - whatever checkCar throws
 *
 * Idempotent: adding a rider already merged into this car returns it with
 * `changed: false`.
 */
export async function addRiderToCar(
  prisma: PrismaClient,
  driverId: string,
  anchorRideId: string,
  requestRideId: string,
  options: AddRiderOptions = {},
): Promise<RideWithPassengers & { changed: boolean; absorbed?: Pick<Ride, "movingStep" | "movingHoldDriverId" | "movingHoldUntil"> }> {
  return prisma.$transaction(async (tx) => {
    // Lock the car first: two quick "Add" taps (or two drivers' worth of
    // retries) could otherwise both see a free seat.
    // Whether this driver has a next trip queued is read in the same statement (no extra round trip).
    const [locked] = await tx.$queryRaw<Array<Ride & { nextTripQueued: boolean }>>`
      SELECT r.*, EXISTS (
        SELECT 1 FROM "Ride" q WHERE q."nextTripDriverId" = ${driverId} AND q.status = 'REQUESTED' AND q."driverId" IS NULL
      ) AS "nextTripQueued"
      FROM "Ride" r WHERE r.id = ${anchorRideId} FOR UPDATE OF r`;
    if (!locked) throw new RideNotFillableError(anchorRideId, "MISSING");
    const { nextTripQueued, ...anchor } = locked;
    if (anchor.driverId !== driverId) {
      throw new NotRideOwnerError(anchorRideId, driverId);
    }
    // A next trip queued (services/ride/nextTrip.ts): no new riders in this car.
    if (nextTripQueued) throw new NextTripQueuedError(driverId);
    const passengers = await tx.ridePassenger.findMany({
      where: { rideId: anchorRideId },
      orderBy: { createdAt: "asc" },
    });
    const fillable = (FILLABLE_STATUSES as readonly string[]).includes(anchor.status);
    // Seats, not bookings: a booking for 2 takes 2 (@rida/shared rides/seats).
    const seated = seatsTaken(passengers);

    // Closes the request and, in the same round trip, reads the fare its
    // rider was quoted (their seat's lockedFare, services/ride/fares).
    const [request] = fillable && seated < PRICING.MAX_SHARED_OCCUPANCY
      ? await tx.$queryRaw<(Ride & { quotedFare: number | null; heldBy: string | null; heldUntil: Date | null })[]>`
          WITH closed AS (
            UPDATE "Ride" r
            SET status = 'CANCELLED', "cancelReason" = 'MERGED_INTO_ANOTHER_RIDE', "mergedIntoRideId" = ${anchorRideId},
              -- Stats: the rider got a car (this one's), and the request closed, now.
              "matchedAt" = COALESCE(r."matchedAt", now()), "cancelledAt" = now(),
              "acceptedVia" = ${options.acceptedVia ?? null},
              -- The moving-car hold ends with the request, in this same write
              -- (it used to be cleared afterwards, in the background: a race).
              "movingHoldDriverId" = NULL, "movingHoldUntil" = NULL
            -- The row as it was before this UPDATE: what the hold WAS (RETURNING gives the new values).
            FROM (SELECT id, "movingHoldDriverId" AS "heldBy", "movingHoldUntil" AS "heldUntil" FROM "Ride" WHERE id = ${requestRideId}) before
            WHERE r.id = before.id AND r.id = ${requestRideId} AND r.status = 'REQUESTED' AND r."driverId" IS NULL AND r.type = 'SHARED'
              AND r."isReviewDemo" = ${anchor.isReviewDemo}
              -- A moving car's head start (services/ride/movingHeadStart.ts): nobody else may add it for those seconds.
              AND (${notInHeadStartSql("r")} OR r."movingHoldDriverId" = ${driverId})
              -- Queued on a busy driver as their next trip (services/ride/nextTrip.ts): theirs alone.
              AND r."nextTripDriverId" IS NULL
            RETURNING r.*, before."heldBy", before."heldUntil"
          )
          SELECT closed.*, (
            SELECT seat."lockedFare" FROM "RidePassenger" seat
            WHERE seat."rideId" = closed.id AND seat.status <> 'CANCELLED'
            ORDER BY (seat."riderId" = closed."riderId") DESC, seat."createdAt" ASC
            LIMIT 1
          ) AS "quotedFare"
          FROM closed`
      : [];

    if (!request) {
      // A retry of an add that already landed is a success, not an error.
      const existing = await tx.ride.findUnique({
        where: { id: requestRideId },
        select: { mergedIntoRideId: true },
      });
      if (existing?.mergedIntoRideId === anchorRideId) {
        return { ...anchor, passengers, changed: false };
      }
      if (!fillable) throw new RideNotFillableError(anchorRideId, anchor.status);
      if (seated >= PRICING.MAX_SHARED_OCCUPANCY) throw new NoSeatsAvailableError(anchorRideId);
      throw new RequestRideUnavailableError(requestRideId);
    }

    // Seats are counted again here, with the car locked: a booking for more
    // seats than are left is refused (the whole transaction, request
    // included, rolls back), never squeezed in.
    if (request.occupancy > PRICING.MAX_SHARED_OCCUPANCY - seated) throw new NoSeatsAvailableError(anchorRideId);

    // The rider's own pins, note and quoted fare travel with them onto their new seat.
    const candidate: AddCandidate = {
      quotedFare: request.quotedFare ?? currentSeatFare("SHARED"),
      seats: request.occupancy,
      riderId: request.riderId,
      pickupZoneId: request.pickupZoneId,
      dropoffZoneId: request.dropoffZoneId,
      pickupLat: request.pickupLat,
      pickupLng: request.pickupLng,
      pickupLabel: request.pickupLabel,
      pickupPlaceId: request.pickupPlaceId,
      dropoffLat: request.dropoffLat,
      dropoffLng: request.dropoffLng,
      dropoffLabel: request.dropoffLabel,
      dropoffPlaceId: request.dropoffPlaceId,
      pickupNote: request.pickupNote,
    };
    options.checkCar?.({ anchor, passengers, candidate });

    const joined = await joinLoadedSharedRideTx(tx, anchor, passengers, candidate, {
      freezeExistingFares: anchor.status === "IN_PROGRESS",
    });

    return {
      ...joined.ride,
      passengers: joined.passengers,
      changed: true,
      // The request as it was absorbed (its moving-car hold, if any), from the same UPDATE.
      absorbed: { movingStep: request.movingStep, movingHoldDriverId: request.heldBy, movingHoldUntil: request.heldUntil },
    };
  }, TX_OPTIONS);
}

/**
 * Departure finalization (Phase 2d): ARRIVED -> IN_PROGRESS.
 *
 * Verifies `driverId` owns the ride and it's ARRIVED, then delegates to
 * `applyRideTransition`, which stamps `departedAt` and validates the
 * transition via the state machine. From this point lockedFares are frozen
 * permanently — `addRiderToCar` rejects any ride that isn't MATCHED/ARRIVED,
 * so no recompute can run on an IN_PROGRESS ride.
 *
 */
export async function departRide(
  prisma: PrismaClient,
  driverId: string,
  rideId: string,
  now: Date = new Date(),
) {
  const ride = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });

  if (ride.driverId !== driverId) {
    throw new NotRideOwnerError(rideId, driverId);
  }
  if (ride.status !== "ARRIVED") {
    throw new RideNotReadyToDepartError(rideId, ride.status);
  }

  return applyRideTransition(prisma, rideId, "IN_PROGRESS", {}, now);
}
