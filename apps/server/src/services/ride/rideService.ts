import type { PrismaClient, Prisma, Ride, RidePassenger } from "@prisma/client";
import {
  PRICING,
  UNDO_ACCEPTED_FOR_MS,
  seatsTaken,
  validateSharedOccupancy,
  waitFeeDue,
  type WaitFeeSettings,
} from "@rida/shared";
import type { PassengerStatus, RideStatus, RidePinFields, UndoableStep } from "@rida/shared";
import {
  isActivePassengerStatus,
  transitionPassenger,
  transitionRide,
  type RideTransitionContext,
} from "./stateMachine";
import { recomputeLockedFares, type LockedFarePassenger } from "./lockedFare";
import { currentSeatFare } from "./fares";
import { CLEARED_WAIT, type WaitTimerCheck } from "./waitFee";
import {
  InvalidTransitionError,
  NoShowTooEarlyError,
  NotRideOwnerError,
  PassengerNotFoundError,
  UndoRefusedError,
} from "./errors";

export type Tx = Prisma.TransactionClient | PrismaClient;

/**
 * Neon's pooled connection has noticeable per-query latency, and these
 * transactions issue several sequential queries — raise the interactive
 * transaction timeout above Prisma's 5s default to avoid spurious P2028s.
 * maxWait (how long to wait for a pooled connection before the transaction
 * may start) is raised from Prisma's 2 s for the same reason: under a busy
 * pool, "Unable to start a transaction in the given time" was a 500 for a
 * perfectly valid status change.
 */
const TX_OPTIONS = { timeout: 20000, maxWait: 10_000 } as const;

/**
 * Validates and applies a Ride status transition inside a transaction.
 * Throws InvalidTransitionError for illegal moves (no DB writes occur).
 *
 * Side effects beyond status/cancelReason:
 * - MATCHED -> REQUESTED (driver backout): clears driverId, preserves passengers.
 * - ARRIVED -> IN_PROGRESS (departure): stamps departedAt; lockedFares freeze
 *   permanently from this point (no further recompute calls are made).
 * - IN_PROGRESS -> COMPLETED: stamps completedAt.
 * - * -> REQUESTED: stamps broadcastStartedAt = now, clears decisionStartedAt
 *   and discards any driver rejections (a fresh broadcast/dispatch window
 *   starts, so drivers who declined the previous offer are offered it again).
 * - * -> AWAITING_RIDER_DECISION: stamps decisionStartedAt = now (the 90s
 *   grace period for the rider's decision starts).
 *
 * `now` is injectable so timeout-related transitions can be driven by tests
 * without depending on wall-clock time.
 */
export async function applyRideTransition(
  prisma: PrismaClient,
  rideId: string,
  toStatus: RideStatus,
  ctx: RideTransitionContext = {},
  now: Date = new Date(),
) {
  return prisma.$transaction((tx) => transitionRideTx(tx, rideId, toStatus, ctx, now), TX_OPTIONS);
}

/**
 * Core of `applyRideTransition`, factored out so it can be composed inside a
 * larger transaction (Phase 6b-3: `applyPassengerTransition` walks the ride
 * forward on first-pickup/last-dropoff without opening a second, nested
 * transaction — `tx` here is already an open transaction client).
 */
async function transitionRideTx(
  tx: Tx,
  rideId: string,
  toStatus: RideStatus,
  ctx: RideTransitionContext = {},
  now: Date = new Date(),
) {
  const ride = await tx.ride.findUniqueOrThrow({ where: { id: rideId } });
  const result = transitionRide(ride, toStatus, ctx);

  const data: Prisma.RideUpdateInput = {
    status: result.status,
    cancelReason: result.cancelReason,
  };

  if (ride.status === "MATCHED" && toStatus === "REQUESTED" && ride.driverId) {
    data.driver = { disconnect: true };
  }
  if (toStatus === "IN_PROGRESS") {
    data.departedAt = new Date();
  }
  if (toStatus === "COMPLETED") {
    data.completedAt = new Date();
  }
  // Stats (admin dashboard): time to match, when it was cancelled, and
  // whether it ever found no driver in time.
  if (toStatus === "MATCHED" && !ride.matchedAt) data.matchedAt = now;
  if (toStatus === "CANCELLED") data.cancelledAt = now;
  if (toStatus === "AWAITING_RIDER_DECISION" && !ride.noDriverFoundAt) data.noDriverFoundAt = now;
  if (toStatus === "CANCELLED" && ctx.riderCancel) {
    // Same write as the status change, so a cancel can never be recorded
    // without the reason the rider gave for it.
    data.riderCancelReason = ctx.riderCancel.reason;
    data.riderCancelNote = ctx.riderCancel.note;
  }
  if (toStatus === "REQUESTED") {
    data.broadcastStartedAt = now;
    data.decisionStartedAt = null;
    // Phase 4: a fresh broadcast window is a fresh offer, so previous
    // declines are discarded and every eligible driver — including the ones
    // who passed last time — sees it again. A rejection says "not this
    // offer", not "never this ride"; the driver's circumstances (location,
    // whether they already have a fare) have very likely changed by the time
    // a ride comes back around.
    await tx.rideRejection.deleteMany({ where: { rideId } });
  }
  if (toStatus === "AWAITING_RIDER_DECISION") {
    data.decisionStartedAt = now;
  }

  return tx.ride.update({ where: { id: rideId }, data });
}

export interface PassengerTransitionResult {
  passenger: RidePassenger;
  /** The ride after the transition, with ALL its passengers — built from the
   * rows this call already read and wrote, never re-fetched. */
  ride: Ride & { passengers: RidePassenger[] };
  /**
   * False when the passenger was already in the requested status: nothing was
   * written and the caller should skip its side effects (socket events, SMS,
   * payment finalisation). Makes every driver action safe to retry — the app
   * retries after a timeout, and the first attempt may well have landed.
   */
  changed: boolean;
  /** The ride's status before this call, so callers can tell what moved. */
  rideStatusBefore: RideStatus;
  /**
   * An "arrived" with `wait`: whether this call started the rider's wait
   * timer ("STARTED"), or why not. Absent for other actions, for an older
   * driver app, and for a seat whose timer was already running.
   */
  waitTimer?: WaitTimerCheck;
}

/**
 * "Arrived" from a driver app that knows the wait fee (services/ride/
 * waitFee.ts): the settings now, and whether the driver is close enough to
 * this seat's pickup (worked out from the seat read in the transaction).
 */
export interface ArrivalWaitOptions {
  settings: WaitFeeSettings;
  check: (seat: RidePassenger) => WaitTimerCheck;
}

export interface PassengerTransitionOptions {
  /**
   * The statuses this action may start from (e.g. a driver may cancel a
   * seat only while WAITING). Anything else is an InvalidTransitionError,
   * even where the state machine itself would allow it.
   */
  onlyFrom?: readonly PassengerStatus[];
  /** The ride id from the URL; a passenger on another ride is "not found". */
  expectedRideId?: string;
  /** The acting driver; any other driver gets NotRideOwnerError. */
  expectedDriverId?: string;
  /** Cancel as "rider didn't show": only from ARRIVED, and only once the seat's noShowOpensAt has passed. */
  noShow?: boolean;
  /**
   * "Arrived" from a driver app that shows the wait timer: starts it if the
   * driver is close enough — also on a seat already ARRIVED without one
   * (the driver tapped again from nearer). Without it (an older driver app)
   * an arrival starts no timer and no fee, and "rider didn't show" opens
   * `legacyNoShowMinutes` after arriving.
   */
  wait?: ArrivalWaitOptions;
  /** The no-show wait for an arrival without `wait` (the setting now). */
  legacyNoShowMinutes?: number;
}

/**
 * Validates and applies a RidePassenger status transition inside a transaction.
 *
 * Round trips matter here (every query is a trip to the database, one after
 * another), so the whole thing is: lock the ride (one query that also finds
 * it from the passenger), read its passengers, write the passenger, and write
 * the ride if it moves. The result is assembled from those rows. See
 * routes/driverRoundTrips.test.ts for the budget this is held to.
 *
 * Side effects, all decided from the passenger list read AFTER the lock (so
 * two concurrent taps on the same car serialize and never both think they
 * were "last"):
 *
 * - WAITING -> ARRIVED: stamps arrivedAt. If the ride is still MATCHED it
 *   moves to ARRIVED too, so a Ride-alone rider's app, which reads the ride
 *   status, says "your driver has arrived". With `wait` and the driver near
 *   the pickup, the rider's wait timer starts (startWait below).
 * - ARRIVED -> PICKED_UP: stamps pickedUpAt, and the wait fee if the rider
 *   came out after their free wait (waitFeeDue): stamped in waitFee and
 *   ADDED to lockedFare, so the fare, the cash to collect, the commission
 *   and every summary include it. The ride's first pickup walks it to
 *   IN_PROGRESS (through ARRIVED if needed — RIDE_TRANSITIONS is checked for
 *   each hop).
 * - PICKED_UP -> DROPPED_OFF: stamps fareCharged from lockedFare and
 *   droppedOffAt, and lowers occupancy to the seats still in the car or
 *   waiting for it (0 once the last rider is out); the last active
 *   passenger's drop-off completes the ride.
 *
 * Seats are independent: nothing here makes one rider wait for another, so
 * the driver can pick up and drop off in any order (a drop-off still needs
 * that rider's own pickup — the passenger state machine).
 * - -> CANCELLED: recomputes occupancy. If nobody is left in the car, the
 *   ride ends: COMPLETED if it is under way (someone was carried — a ride
 *   past the point of no return can only complete), otherwise CANCELLED
 *   (ALL_PASSENGERS_LEFT). It used to always try CANCELLED, which the state
 *   machine refuses for an IN_PROGRESS ride — cancelling the last waiting
 *   rider after the others were dropped off failed and left the ride stuck.
 *
 * Idempotent: asking for the status the passenger already has returns the
 * current state with `changed: false` and writes nothing.
 *
 * Per-rider fare summaries and the CASH commission ledger are NOT done here —
 * the caller does that after commit when `ride.status` became COMPLETED.
 */
export async function applyPassengerTransition(
  prisma: PrismaClient,
  passengerId: string,
  toStatus: PassengerStatus,
  now: Date = new Date(),
  options: PassengerTransitionOptions = {},
): Promise<PassengerTransitionResult> {
  return prisma.$transaction(async (tx) => {
    // Lock the ride row, found through the passenger, in one round trip.
    // Locking before reading siblings is what serializes concurrent actions
    // on the same car. A drop-off locks it by writing its occupancy at once
    // (an UPDATE takes the same row lock): the seats still in the car or
    // waiting for it, without this rider's. No extra round trip (the
    // driverRoundTrips budget); a refused drop-off rolls it back with the rest.
    const locked =
      toStatus === "DROPPED_OFF"
        ? await tx.$queryRaw<Ride[]>`
            UPDATE "Ride" r SET occupancy = (
              SELECT COALESCE(SUM(p.seats), 0)::int FROM "RidePassenger" p
              WHERE p."rideId" = r.id AND p.id <> ${passengerId} AND p.status IN ('WAITING', 'ARRIVED', 'PICKED_UP')
            )
            WHERE r.id = (SELECT "rideId" FROM "RidePassenger" WHERE id = ${passengerId})
            RETURNING r.*`
        : await tx.$queryRaw<Ride[]>`
            SELECT r.* FROM "Ride" r
            WHERE r.id = (SELECT "rideId" FROM "RidePassenger" WHERE id = ${passengerId})
            FOR UPDATE`;
    const ride = locked[0];
    if (!ride || (options.expectedRideId && ride.id !== options.expectedRideId)) {
      throw new PassengerNotFoundError(passengerId);
    }
    if (options.expectedDriverId && ride.driverId !== options.expectedDriverId) {
      throw new NotRideOwnerError(ride.id, options.expectedDriverId);
    }

    const passengers = await tx.ridePassenger.findMany({
      where: { rideId: ride.id },
      orderBy: { createdAt: "asc" },
    });
    const passenger = passengers.find((p) => p.id === passengerId)!;

    const rideStatusBefore = ride.status as RideStatus;
    if (passenger.status === toStatus) {
      // Already there by the driver's earlier tap, but without a timer: a
      // tap from close enough starts it now (nothing else changes).
      if (toStatus === "ARRIVED" && options.wait && !passenger.waitStartedAt) {
        const check = options.wait.check(passenger);
        if (check !== "STARTED") return { passenger, ride: { ...ride, passengers }, changed: false, rideStatusBefore, waitTimer: check };
        const started = await tx.ridePassenger.update({
          where: { id: passengerId },
          data: await startWait(tx, passenger, options.wait.settings, now),
        });
        const withStarted = passengers.map((p) => (p.id === passengerId ? started : p));
        return { passenger: started, ride: { ...ride, passengers: withStarted }, changed: false, rideStatusBefore, waitTimer: "STARTED" };
      }
      return { passenger, ride: { ...ride, passengers }, changed: false, rideStatusBefore };
    }
    if (options.onlyFrom && !options.onlyFrom.includes(passenger.status as PassengerStatus)) {
      throw new InvalidTransitionError("RidePassenger", passenger.status, toStatus);
    }
    transitionPassenger(passenger, toStatus);

    if (options.noShow) {
      // Set when the wait timer started (or at arrival, from an older driver
      // app); null: no timer yet — the driver wasn't near the pickup.
      const availableAt = passenger.noShowOpensAt;
      if (passenger.status !== "ARRIVED" || !availableAt || availableAt > now) {
        throw new NoShowTooEarlyError(availableAt);
      }
    }

    let waitTimer: WaitTimerCheck | undefined;
    let waitData: Prisma.RidePassengerUpdateInput = {};
    if (toStatus === "ARRIVED") {
      if (options.wait) {
        waitTimer = options.wait.check(passenger);
        if (waitTimer === "STARTED") waitData = await startWait(tx, passenger, options.wait.settings, now);
      } else if (options.legacyNoShowMinutes) {
        waitData = { noShowOpensAt: new Date(now.getTime() + options.legacyNoShowMinutes * 60_000) };
      }
    }
    const fee = toStatus === "PICKED_UP" ? waitFeeDue(passenger, now) : 0;
    if (fee > 0) {
      waitData = { waitFee: fee, lockedFare: (passenger.lockedFare ?? currentSeatFare(ride.type)) + fee };
    }

    const updatedPassenger = await tx.ridePassenger.update({
      where: { id: passengerId },
      data: {
        status: toStatus,
        ...(toStatus === "ARRIVED" ? { arrivedAt: now } : {}),
        ...(toStatus === "PICKED_UP" ? { pickedUpAt: now } : {}),
        ...(toStatus === "DROPPED_OFF" ? { fareCharged: passenger.lockedFare, droppedOffAt: now } : {}),
        ...(options.noShow ? { noShowAt: now } : {}),
        ...waitData,
      },
    });
    const allPassengers = passengers.map((p) => (p.id === passengerId ? updatedPassenger : p));
    const others = passengers.filter((p) => p.id !== passengerId);

    // Work out where the ride goes, checking every hop against the ride
    // state machine, then write it once.
    const rideData: Prisma.RideUpdateInput = {};
    let status = ride.status as RideStatus;
    const hop = (to: RideStatus, ctx: RideTransitionContext = {}) => {
      const result = transitionRide({ status }, to, ctx);
      status = result.status;
      rideData.status = result.status;
      rideData.cancelReason = result.cancelReason;
      if (to === "IN_PROGRESS") rideData.departedAt = now;
      if (to === "COMPLETED") rideData.completedAt = now;
    };

    if (toStatus === "ARRIVED" && status === "MATCHED") hop("ARRIVED");

    if (toStatus === "PICKED_UP" && status !== "IN_PROGRESS") {
      const someoneAlreadyMoving = others.some((p) => p.status === "PICKED_UP" || p.status === "DROPPED_OFF");
      if (!someoneAlreadyMoving) {
        if (status === "MATCHED") hop("ARRIVED");
        hop("IN_PROGRESS");
      }
    }

    if (toStatus === "DROPPED_OFF") {
      // Seats still in the car or waiting for it (15 Dec): a drop-off frees its
      // seats, as a cancel does, so occupancy never counts riders already out.
      // The lock above wrote it; written again only if the seats read since
      // (after the lock) say otherwise.
      const left = seatsTaken(others);
      if (ride.occupancy !== left) rideData.occupancy = left;
      if (!others.some((p) => isActivePassengerStatus(p.status))) hop("COMPLETED");
    }

    if (toStatus === "CANCELLED") {
      const remaining = others.filter((p) => isActivePassengerStatus(p.status)).length;
      // Seats left in the car (a booking for 2 takes 2).
      rideData.occupancy = seatsTaken(others);
      if (remaining === 0) {
        if (status === "IN_PROGRESS") hop("COMPLETED");
        else hop("CANCELLED", { cancelReason: "ALL_PASSENGERS_LEFT" });
      }
    }

    const finalRide =
      Object.keys(rideData).length > 0 ? await tx.ride.update({ where: { id: ride.id }, data: rideData }) : ride;

    return {
      passenger: updatedPassenger,
      ride: { ...finalRide, passengers: allPassengers },
      changed: true,
      rideStatusBefore,
      ...(waitTimer ? { waitTimer } : {}),
    };
  }, PASSENGER_TX_OPTIONS);
}

/**
 * The columns that start a rider's wait timer now, from the settings now:
 * free wait, fee (none when the setting is 0), when "rider didn't show"
 * opens — and warned at once if their app already shows the countdown (the
 * arrival push, sent after the commit, may warn them too: waitFee.ts).
 */
async function startWait(
  tx: Tx,
  seat: RidePassenger,
  settings: WaitFeeSettings,
  now: Date,
): Promise<Prisma.RidePassengerUpdateInput> {
  const rider = await tx.user.findUnique({ where: { id: seat.riderId }, select: { waitFeeAppAt: true } });
  return {
    waitStartedAt: now,
    freeWaitEndsAt: new Date(now.getTime() + settings.freeWaitSeconds * 1000),
    waitFeeAmount: settings.feePesewas > 0 ? settings.feePesewas : null,
    noShowOpensAt: new Date(now.getTime() + settings.noShowMinutes * 60_000),
    riderWarnedAt: rider?.waitFeeAppAt ? now : null,
  };
}


export interface UndoStepOptions {
  /** The ride id from the URL; a passenger on another ride is "not found". */
  expectedRideId: string;
  /** The acting driver; any other driver gets NotRideOwnerError. */
  expectedDriverId: string;
  /**
   * Undoing a pickup marked straight from WAITING (the app sent "I'm here"
   * with it): the arrival goes too, if it is as recent as the pickup.
   */
  withArrival?: boolean;
}

/**
 * Undoes a driver's pickup or drop-off shortly after it (the trip screen's
 * "Undo"), inside the same ride lock as every other seat action.
 *
 * Taken only while ALL of these hold, else UndoRefusedError says why:
 * - the step happened at most UNDO_ACCEPTED_FOR_MS ago (pickedUpAt /
 *   droppedOffAt, the server's own clock);
 * - nothing later happened to that seat: a pickup can't be undone once the
 *   rider is dropped off; a drop-off can't be undone once the rider has
 *   rated the trip or booked another ride;
 * - it wasn't the trip's last drop-off. That one closed the trip — every
 *   rider's fare summary, the cash-owed entry, the driver's summary — and is
 *   never undone (the ride is COMPLETED, which also refuses any drop-off
 *   undone after another rider's later drop-off closed the trip).
 *
 * What is put back:
 * - pickup: the seat to ARRIVED (or WAITING, `withArrival`, with its wait
 *   timer), pickedUpAt cleared, and a wait fee charged at it taken off
 *   lockedFare again. If no rider is in the car or dropped off any more, the ride
 *   leaves IN_PROGRESS again (to ARRIVED, or MATCHED when no one is being
 *   waited for) and departedAt is cleared — the one way back out of
 *   IN_PROGRESS, so the car is exactly as it was before that pickup.
 * - drop-off: the seat to PICKED_UP, fareCharged and droppedOffAt cleared;
 *   their trip is going on again (riderTripComplete is false).
 *
 * Idempotent like the steps: a seat already where the undo puts it answers
 * `changed: false` and nothing is written.
 */
export async function undoPassengerStep(
  prisma: PrismaClient,
  passengerId: string,
  step: UndoableStep,
  now: Date,
  options: UndoStepOptions,
): Promise<PassengerTransitionResult> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Ride[]>`
      SELECT r.* FROM "Ride" r
      WHERE r.id = (SELECT "rideId" FROM "RidePassenger" WHERE id = ${passengerId})
      FOR UPDATE`;
    const ride = locked[0];
    if (!ride || ride.id !== options.expectedRideId) throw new PassengerNotFoundError(passengerId);
    if (ride.driverId !== options.expectedDriverId) throw new NotRideOwnerError(ride.id, options.expectedDriverId);

    const passengers = await tx.ridePassenger.findMany({
      where: { rideId: ride.id },
      orderBy: { createdAt: "asc" },
    });
    const passenger = passengers.find((p) => p.id === passengerId)!;
    const rideStatusBefore = ride.status as RideStatus;
    const unchanged = { passenger, ride: { ...ride, passengers }, changed: false, rideStatusBefore };
    const recent = (at: Date | null) => !!at && now.getTime() - at.getTime() <= UNDO_ACCEPTED_FOR_MS;

    if (ride.status === "COMPLETED" || ride.status === "CANCELLED") {
      throw new UndoRefusedError("TRIP_ENDED", "This trip has ended, so it can't be undone.");
    }

    let data: Prisma.RidePassengerUpdateInput;
    if (step === "pickup") {
      if (passenger.status === "WAITING" || passenger.status === "ARRIVED") return unchanged;
      if (passenger.status !== "PICKED_UP") {
        throw new UndoRefusedError("UNDO_TOO_LATE", passenger.status === "DROPPED_OFF"
          ? "This rider has already been dropped off."
          : "This rider is no longer on your trip.");
      }
      if (!recent(passenger.pickedUpAt)) throw new UndoRefusedError("UNDO_EXPIRED", "Too late to undo this pickup.");
      const clearArrival = !!options.withArrival && recent(passenger.arrivedAt);
      data = {
        status: clearArrival ? "WAITING" : "ARRIVED",
        pickedUpAt: null,
        ...(clearArrival ? { arrivedAt: null, ...CLEARED_WAIT } : {}),
        // A wait fee charged at that pickup goes with it (the next pickup works it out again).
        ...(passenger.waitFee ? { waitFee: null, lockedFare: (passenger.lockedFare ?? 0) - passenger.waitFee } : {}),
      };
    } else {
      if (passenger.status === "PICKED_UP") return unchanged;
      if (passenger.status !== "DROPPED_OFF") {
        throw new UndoRefusedError("UNDO_TOO_LATE", "This rider isn't dropped off.");
      }
      if (!recent(passenger.droppedOffAt)) throw new UndoRefusedError("UNDO_EXPIRED", "Too late to undo this drop-off.");
      const [rated, rebooked] = await Promise.all([
        tx.rating.findFirst({ where: { rideId: ride.id, raterId: passenger.riderId }, select: { id: true } }),
        tx.ride.findFirst({
          where: { riderId: passenger.riderId, id: { not: ride.id }, createdAt: { gt: passenger.droppedOffAt! } },
          select: { id: true },
        }),
      ]);
      if (rated) throw new UndoRefusedError("UNDO_TOO_LATE", "This rider has already rated the trip.");
      if (rebooked) throw new UndoRefusedError("UNDO_TOO_LATE", "This rider has already booked another ride.");
      // The freed seat went to a new rider: putting this one back would seat five.
      const seated = seatsTaken(passengers);
      if (seated + passenger.seats > PRICING.MAX_SHARED_OCCUPANCY) {
        throw new UndoRefusedError("CAR_FULL", "That seat has gone to another rider, so this drop-off can't be undone.");
      }
      data = { status: "PICKED_UP", droppedOffAt: null, fareCharged: null };
    }

    const updatedPassenger = await tx.ridePassenger.update({ where: { id: passengerId }, data });
    const allPassengers = passengers.map((p) => (p.id === passengerId ? updatedPassenger : p));

    // A pickup undone: the car goes back to before its first pickup if no
    // one is in it (or has been carried) any more.
    const rideData: Prisma.RideUpdateInput = {};
    // A drop-off undone: that rider's seats count again.
    if (step === "dropoff") rideData.occupancy = seatsTaken(allPassengers);
    const moving = allPassengers.some((p) => p.status === "PICKED_UP" || p.status === "DROPPED_OFF");
    const waitedFor = allPassengers.some((p) => p.status === "ARRIVED");
    if (step === "pickup" && !moving) {
      if (ride.status === "IN_PROGRESS") {
        rideData.status = waitedFor ? "ARRIVED" : "MATCHED";
        rideData.departedAt = null;
      } else if (ride.status === "ARRIVED" && !waitedFor) {
        rideData.status = "MATCHED";
      }
    }
    const finalRide =
      Object.keys(rideData).length > 0 ? await tx.ride.update({ where: { id: ride.id }, data: rideData }) : ride;

    return {
      passenger: updatedPassenger,
      ride: { ...finalRide, passengers: allPassengers },
      changed: true,
      rideStatusBefore,
    };
  }, PASSENGER_TX_OPTIONS);
}

/**
 * A driver action waits up to maxWait for a pooled connection before its
 * transaction may start. Prisma's 2 s default turned a busy pool into
 * "Unable to start a transaction in the given time" — a 500 the app showed
 * as "reverted" although nothing was wrong with the action itself.
 */
const PASSENGER_TX_OPTIONS = { timeout: 20_000, maxWait: 10_000 } as const;

export interface JoinSharedRideInput extends Partial<RidePinFields> {
  riderId: string;
  pickupZoneId: string;
  dropoffZoneId: string;
  /**
   * The fare this rider was quoted on their own request (its seat's
   * lockedFare), when they come from one: they keep it, however the price
   * list changed since (and it may be the far-trip price).
   */
  quotedFare?: number | null;
  /** Seats the booking takes (default 1): they all count against the car's 4. */
  seats?: number;
}

/**
 * Adds a new passenger to a SHARED ride at their quoted fare; everyone
 * already in keeps theirs (recomputeLockedFares).
 * Throws if the resulting occupancy would exceed 4 (validateSharedOccupancy).
 *
 * Core logic lives in `joinSharedRideTx` so it can be composed inside a
 * larger transaction (e.g. addRiderToCar in Phase 2d); this wrapper opens
 * its own transaction for standalone callers.
 */
export async function joinSharedRide(
  prisma: PrismaClient,
  rideId: string,
  input: JoinSharedRideInput,
) {
  return prisma.$transaction((tx) => joinSharedRideTx(tx, rideId, input), TX_OPTIONS);
}

export async function joinSharedRideTx(tx: Tx, rideId: string, input: JoinSharedRideInput) {
  const ride = await tx.ride.findUniqueOrThrow({
    where: { id: rideId },
    include: { passengers: true },
  });
  const { passengers, ...rideFields } = ride;
  return joinLoadedSharedRideTx(tx, rideFields, passengers, input);
}

/**
 * The body of joinSharedRideTx for a caller that has already read (and
 * ideally locked) the ride and its passengers — addRiderToCar — so the join
 * doesn't read them a second time.
 */
export async function joinLoadedSharedRideTx(
  tx: Tx,
  ride: Ride,
  passengers: readonly RidePassenger[],
  input: JoinSharedRideInput,
  options: {
    /**
     * After departure fares are frozen: leave every existing rider's locked
     * fare exactly as it is (no ratchet) and give the newcomer the flat rate.
     */
    freezeExistingFares?: boolean;
  } = {},
) {
  const rideId = ride.id;
  if (ride.type !== "SHARED") {
    throw new Error("joinSharedRide: ride is not a SHARED ride");
  }

  const activePassengers = passengers.filter((p) =>
    isActivePassengerStatus(p.status),
  );
  // Seats, not bookings (a booking for 2 takes 2): never past the car's 4.
  const seats = input.seats ?? 1;
  const newOccupancy = seatsTaken(activePassengers) + seats;
  validateSharedOccupancy(newOccupancy);

  const newRate = currentSeatFare("SHARED");

  const passengersForRecompute: LockedFarePassenger[] = [
    ...activePassengers.map((p) => ({
      id: p.id,
      status: p.status,
      lockedFare: p.lockedFare ?? newRate,
    })),
    {
      id: "__new__",
      status: "WAITING" as const,
      // Their own quote (it may be the far price); the flat rate if none.
      lockedFare: input.quotedFare ?? newRate,
    },
  ];

  const recomputed = options.freezeExistingFares
    ? passengersForRecompute
    : recomputeLockedFares(passengersForRecompute, { type: "JOIN" });

  const refared = new Map<string, number>();
  for (const p of recomputed) {
    if (p.id === "__new__") continue;
    const original = activePassengers.find((a) => a.id === p.id);
    if (original && original.lockedFare !== p.lockedFare) {
      await tx.ridePassenger.update({
        where: { id: p.id },
        data: { lockedFare: p.lockedFare },
      });
      refared.set(p.id, p.lockedFare);
    }
  }

  const newPassengerLockedFare =
    recomputed.find((p) => p.id === "__new__")?.lockedFare ?? newRate;

  const newPassenger = await tx.ridePassenger.create({
    data: {
      rideId,
      riderId: input.riderId,
      pickupZoneId: input.pickupZoneId,
      dropoffZoneId: input.dropoffZoneId,
      status: "WAITING",
      lockedFare: newPassengerLockedFare,
      seats,
      pickupLat: input.pickupLat ?? null,
      pickupLng: input.pickupLng ?? null,
      pickupLabel: input.pickupLabel ?? null,
      pickupPlaceId: input.pickupPlaceId ?? null,
      dropoffLat: input.dropoffLat ?? null,
      dropoffLng: input.dropoffLng ?? null,
      dropoffLabel: input.dropoffLabel ?? null,
      dropoffPlaceId: input.dropoffPlaceId ?? null,
      pickupNote: input.pickupNote ?? null,
    },
  });

  const updatedRide = await tx.ride.update({
    where: { id: rideId },
    data: { occupancy: newOccupancy },
  });

  return {
    passenger: newPassenger,
    ride: updatedRide,
    /** Every passenger on the ride afterwards, the new one last. */
    passengers: [
      ...passengers.map((p) => (refared.has(p.id) ? { ...p, lockedFare: refared.get(p.id)! } : p)),
      newPassenger,
    ],
  };
}
