import type { Prisma } from "@prisma/client";
import { FLAGGED_RIDER_CANCEL_REASONS, RIDER_CANCEL_REASON_LABELS, maskPhone } from "@rida/shared";
import { rideFareForAdmin } from "../ride/fares";
import { ACTIVE_RIDE_STATUSES } from "../ride/activeRide";
import { cancelledBy } from "./facts";

/**
 * One ride as every admin list shows it (Rides, Overview, Cancellations,
 * a rider's rides). Phone numbers are masked ("+233*****146"): the full
 * number is only in a person's detail panel. Exact pins are not in lists.
 */
export const RIDE_ROW_SELECT = {
  id: true,
  status: true,
  type: true,
  source: true,
  occupancy: true,
  createdAt: true,
  completedAt: true,
  cancelledAt: true,
  cancelReason: true,
  riderCancelReason: true,
  riderCancelNote: true,
  paymentMethod: true,
  booking: true,
  pickupLabel: true,
  dropoffLabel: true,
  // How a driver took it (POPUP, LIST, BOARD, AUTO, next_trip), and a next trip queued on a busy driver.
  acceptedVia: true,
  nextTripDriverId: true,
  nextTripQueuedAt: true,
  nextTripDriver: { select: { id: true, name: true } },
  // The fare is read from the seats (Ride.fareTotal is never written).
  passengers: { select: { status: true, lockedFare: true, fareCharged: true, seats: true, waitFee: true } },
  rider: { select: { id: true, name: true, phone: true } },
  driver: { select: { id: true, name: true, driver: { select: { id: true, plate: true } } } },
  pickupZone: { select: { id: true, name: true } },
  dropoffZone: { select: { id: true, name: true } },
} satisfies Prisma.RideSelect;

export type RideRowSource = Prisma.RideGetPayload<{ select: typeof RIDE_ROW_SELECT }>;

/** A person's number for a list: masked; a closed account's placeholder isn't a number at all. */
export function listPhone(phone: string): string | null {
  return phone.startsWith("+233") ? maskPhone(phone) : null;
}

export function rideRow(ride: RideRowSource) {
  const fare = rideFareForAdmin(ride.type, ride.status, ride.passengers);
  return {
    id: ride.id,
    createdAt: ride.createdAt.toISOString(),
    completedAt: ride.completedAt?.toISOString() ?? null,
    cancelledAt: ride.cancelledAt?.toISOString() ?? null,
    status: ride.status,
    /** Still going on (searching, a driver on the way, on the trip): to spot stuck ones. */
    open: ACTIVE_RIDE_STATUSES.includes(ride.status),
    source: ride.source,
    paymentMethod: ride.paymentMethod,
    /** Booked ahead (a scheduled booking that became this ride) or live. */
    booking: ride.booking === "LIVE" ? ("LIVE" as const) : ("SCHEDULED" as const),
    /** Wait fees charged on its seats (pesewas, included in the fare). */
    waitFeePesewas: ride.passengers.reduce((n, p) => n + (p.status === "CANCELLED" ? 0 : (p.waitFee ?? 0)), 0),
    /** Seats still on it (or carried, once completed). */
    seats: ride.passengers.filter((p) => p.status !== "CANCELLED").reduce((n, p) => n + p.seats, 0) || ride.occupancy,
    /** Pesewas, from the seats' stored fares; null for a cancelled ride. */
    fareTotal: fare.pesewas,
    fareFinal: fare.final,
    rider: { id: ride.rider.id, name: ride.rider.name, maskedPhone: listPhone(ride.rider.phone) },
    driver: ride.driver
      ? { id: ride.driver.id, driverId: ride.driver.driver?.id ?? null, name: ride.driver.name, plate: ride.driver.driver?.plate ?? null }
      : null,
    pickup: ride.pickupLabel ?? ride.pickupZone.name,
    dropoff: ride.dropoffLabel ?? ride.dropoffZone.name,
    pickupZone: ride.pickupZone,
    dropoffZone: ride.dropoffZone,
    cancelReason: ride.cancelReason,
    cancelledBy: cancelledBy(ride),
    riderCancelReason: ride.riderCancelReason,
    riderCancelReasonLabel: ride.riderCancelReason ? RIDER_CANCEL_REASON_LABELS[ride.riderCancelReason] : null,
    riderCancelNote: ride.riderCancelNote,
    riderCancelFlagged: ride.riderCancelReason !== null && FLAGGED_RIDER_CANCEL_REASONS.includes(ride.riderCancelReason),
    /** How a driver took it: POPUP, LIST, BOARD, AUTO, or "next_trip" (from a busy driver's queue). Null: older or not taken. */
    acceptedVia: ride.acceptedVia,
    /** Waiting as a busy driver's next trip (services/ride/nextTrip.ts): that driver, and since when. */
    nextTrip:
      ride.status === "REQUESTED" && ride.nextTripDriverId && ride.nextTripDriver
        ? { driverId: ride.nextTripDriver.id, driverName: ride.nextTripDriver.name, queuedAt: (ride.nextTripQueuedAt ?? ride.createdAt).toISOString() }
        : null,
  };
}

export type RideRow = ReturnType<typeof rideRow>;
