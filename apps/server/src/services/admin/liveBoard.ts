import type { PrismaClient } from "@prisma/client";
import { bookingSeats } from "@rida/shared";
import { liveDriverWhere } from "../zones/driverLiveness";
import { freshDriverPositions } from "../zones/livePositions";
import { driverPresenceOf } from "../zones/driverPresence";
import { ACTIVE_DRIVER_STATUSES } from "../ride/stateMachine";
import { AGGREGATE_TTL_MS, cached, cachedAt } from "./cache";
import { waitingRequests } from "./liveRequests";

/**
 * The admin live map (GET /admin/live). Asked every 5 seconds while it is on
 * screen, so it is built from the server's memory: drivers' live positions
 * (services/zones/livePositions.ts), their apps' presence, and the requests
 * waiting for a driver (./liveRequests.ts). The only database part — who the
 * online drivers are and the trips under way — is read at most once a minute
 * for everyone ("the board"), never per request.
 *
 * Positions are exact (admins only), not the rounded ones riders' Home map gets.
 */

/**
 * Who is in a car on the trip right now, in seats (a booking for 2 counts
 * 2): picked up and not yet dropped off, and still to be picked up (waiting
 * or arrived at). Dropped-off, no-show and cancelled riders never count
 * (15 Dec: Live used to count every booking the trip ever had). A trip with
 * no seat rows (older rows) counts its own riders by the trip's state.
 */
export function liveTripCounts(
  passengers: readonly { status: string; seats?: number | null }[],
  trip: { status: string; occupancy: number },
): { onBoard: number; toPickUp: number } {
  if (passengers.length === 0) {
    const people = Math.max(1, trip.occupancy);
    return trip.status === "IN_PROGRESS" ? { onBoard: people, toPickUp: 0 } : { onBoard: 0, toPickUp: people };
  }
  const count = (keep: (status: string) => boolean) => passengers.reduce((n, p) => (keep(p.status) ? n + bookingSeats(p) : n), 0);
  return {
    onBoard: count((s) => s === "PICKED_UP"),
    toPickUp: count((s) => s === "WAITING" || s === "ARRIVED"),
  };
}

/** A live position this old still puts the car on the map. */
export const LIVE_POSITION_FRESH_MS = 2 * 60_000;
const BOARD_KEY = "live:board";

interface BoardDriver {
  userId: string;
  driverId: string;
  name: string;
  plate: string | null;
  isOnline: boolean;
  lastLat: number | null;
  lastLng: number | null;
  lastSeenAt: Date | null;
}

interface BoardTrip {
  rideId: string;
  driverUserId: string;
  status: string;
  type: "LONE" | "SHARED";
  /** Riders in the car or still to be picked up now (onBoard + toPickUp). */
  riders: number;
  /** Seats picked up and not yet dropped off. */
  onBoard: number;
  /** Seats still to be picked up (waiting or arrived at). */
  toPickUp: number;
  stops: Array<{ kind: "pickup" | "dropoff"; latitude: number; longitude: number; label: string; done: boolean }>;
}

/** A request queued on a busy driver as their next trip (services/ride/nextTrip.ts). */
export interface BoardNextTrip {
  rideId: string;
  driverUserId: string;
  driverName: string;
  riderName: string;
  type: "LONE" | "SHARED";
  pickupLabel: string;
  dropoffLabel: string;
  queuedAt: string;
}

interface Board {
  drivers: BoardDriver[];
  trips: BoardTrip[];
  nextTrips: BoardNextTrip[];
}

async function readBoard(prisma: PrismaClient): Promise<Board> {
  const [trips, drivers, queued] = await Promise.all([
    prisma.ride.findMany({
      where: { status: { in: [...ACTIVE_DRIVER_STATUSES] }, isReviewDemo: false, driverId: { not: null } },
      select: {
        id: true,
        driverId: true,
        status: true,
        type: true,
        occupancy: true,
        pickupLat: true,
        pickupLng: true,
        pickupLabel: true,
        dropoffLat: true,
        dropoffLng: true,
        dropoffLabel: true,
        pickupZone: { select: { name: true, latitude: true, longitude: true } },
        dropoffZone: { select: { name: true, latitude: true, longitude: true } },
        passengers: {
          where: { status: { not: "CANCELLED" } },
          select: {
            status: true,
            seats: true,
            pickupLat: true,
            pickupLng: true,
            pickupLabel: true,
            dropoffLat: true,
            dropoffLng: true,
            dropoffLabel: true,
            pickupZone: { select: { name: true, latitude: true, longitude: true } },
            dropoffZone: { select: { name: true, latitude: true, longitude: true } },
          },
        },
      },
    }),
    prisma.driver.findMany({
      // Online and heard from in the last 10 minutes (services/zones/driverLiveness.ts).
      where: { ...liveDriverWhere(), user: { isReviewDemo: false, deletedAt: null } },
      select: {
        id: true,
        userId: true,
        plate: true,
        isOnline: true,
        lastLat: true,
        lastLng: true,
        lastSeenAt: true,
        user: { select: { name: true } },
      },
    }),
    prisma.ride.findMany({
      where: { status: "REQUESTED", driverId: null, nextTripDriverId: { not: null }, isReviewDemo: false },
      select: {
        id: true,
        type: true,
        nextTripDriverId: true,
        nextTripQueuedAt: true,
        pickupLabel: true,
        dropoffLabel: true,
        pickupZone: { select: { name: true } },
        dropoffZone: { select: { name: true } },
        rider: { select: { name: true } },
        nextTripDriver: { select: { name: true } },
      },
      orderBy: { nextTripQueuedAt: "asc" },
    }),
  ]);
  const nextTrips: BoardNextTrip[] = queued.map((q) => ({
    rideId: q.id,
    driverUserId: q.nextTripDriverId!,
    driverName: q.nextTripDriver?.name ?? "",
    riderName: q.rider.name,
    type: q.type,
    pickupLabel: q.pickupLabel ?? q.pickupZone.name,
    dropoffLabel: q.dropoffLabel ?? q.dropoffZone.name,
    queuedAt: (q.nextTripQueuedAt ?? new Date()).toISOString(),
  }));
  const onTripIds = new Set(trips.map((t) => t.driverId!));
  // A driver on a trip who went offline in the app is still driving it.
  const missing = [...onTripIds].filter((id) => !drivers.some((d) => d.userId === id));
  const extra = missing.length
    ? await prisma.driver.findMany({
        where: { userId: { in: missing } },
        select: { id: true, userId: true, plate: true, isOnline: true, lastLat: true, lastLng: true, lastSeenAt: true, user: { select: { name: true } } },
      })
    : [];
  return {
    nextTrips,
    drivers: [...drivers, ...extra].map((d) => ({
      userId: d.userId,
      driverId: d.id,
      name: d.user.name,
      plate: d.plate,
      isOnline: d.isOnline,
      lastLat: d.lastLat,
      lastLng: d.lastLng,
      lastSeenAt: d.lastSeenAt,
    })),
    trips: trips.map((t) => {
      const seats = t.passengers.length ? t.passengers : [{ ...t, status: "WAITING" as const }];
      // Only riders still in the car or waiting for it: dropped-off ones stay on the map as done stops.
      const { onBoard, toPickUp } = liveTripCounts(t.passengers, t);
      return {
        rideId: t.id,
        driverUserId: t.driverId!,
        status: t.status,
        type: t.type,
        riders: onBoard + toPickUp,
        onBoard,
        toPickUp,
        stops: seats.flatMap((s) => [
          {
            kind: "pickup" as const,
            latitude: s.pickupLat ?? s.pickupZone.latitude,
            longitude: s.pickupLng ?? s.pickupZone.longitude,
            label: s.pickupLabel ?? s.pickupZone.name,
            done: s.status === "PICKED_UP" || s.status === "DROPPED_OFF",
          },
          {
            kind: "dropoff" as const,
            latitude: s.dropoffLat ?? s.dropoffZone.latitude,
            longitude: s.dropoffLng ?? s.dropoffZone.longitude,
            label: s.dropoffLabel ?? s.dropoffZone.name,
            done: s.status === "DROPPED_OFF",
          },
        ]),
      };
    }),
  };
}

export async function liveSnapshot(prisma: PrismaClient, now: number = Date.now()) {
  const board = await cached(BOARD_KEY, () => readBoard(prisma), AGGREGATE_TTL_MS, now);
  const positions = freshDriverPositions(LIVE_POSITION_FRESH_MS, now);
  const tripByDriver = new Map(board.trips.map((t) => [t.driverUserId, t]));
  const nextByDriver = new Map(board.nextTrips.map((t) => [t.driverUserId, t.rideId]));

  const drivers = board.drivers.map((d) => {
    const live = positions.get(d.userId);
    const presence = driverPresenceOf(d.userId);
    const trip = tripByDriver.get(d.userId);
    // A trip position seen since the board was read says "on a trip" sooner than the board can.
    const onTrip = Boolean(trip) || Boolean(live?.rideId);
    const position = live
      ? { latitude: live.latitude, longitude: live.longitude, heading: live.heading, at: new Date(live.at).toISOString(), live: true }
      : d.lastLat != null && d.lastLng != null
        ? { latitude: d.lastLat, longitude: d.lastLng, heading: null, at: d.lastSeenAt?.toISOString() ?? null, live: false }
        : null;
    const seenAt = Math.max(live?.at ?? 0, presence?.heardAt ?? 0, d.lastSeenAt?.getTime() ?? 0);
    return {
      userId: d.userId,
      driverId: d.driverId,
      name: d.name,
      plate: d.plate,
      status: onTrip ? ("ON_TRIP" as const) : ("WAITING" as const),
      rideId: trip?.rideId ?? live?.rideId ?? null,
      /** The request queued on them as their next trip, if any. */
      nextTripRideId: nextByDriver.get(d.userId) ?? null,
      position,
      seenAt: seenAt > 0 ? new Date(seenAt).toISOString() : null,
      app: presence ? { connected: presence.connected, state: presence.state } : null,
    };
  });

  const requests = waitingRequests(now).map((r) => ({
    rideId: r.rideId,
    riderId: r.riderId,
    riderName: r.riderName,
    type: r.type,
    requestedAt: new Date(r.requestedAt).toISOString(),
    pickup: r.pickup,
    pickupLabel: r.pickupLabel,
    dropoffLabel: r.dropoffLabel,
    offeredTo: r.offeredTo.size,
    declined: r.declinedBy.size,
    timedOut: r.timedOutWith.size,
  }));

  const onTrip = drivers.filter((d) => d.status === "ON_TRIP").length;
  return {
    generatedAt: new Date(now).toISOString(),
    /** When the drivers' names and the trips were last read from the database. */
    boardAt: new Date(cachedAt(BOARD_KEY) ?? now).toISOString(),
    drivers,
    requests,
    trips: board.trips,
    /** Requests queued on busy drivers as their next trip (not in `requests`: nobody else is offered them). */
    nextTrips: board.nextTrips,
    counts: {
      online: drivers.length,
      onTrip,
      waitingDrivers: drivers.length - onTrip,
      ridersWaiting: requests.length,
      tripsRunning: board.trips.length,
      nextTripsQueued: board.nextTrips.length,
    },
  };
}

export type LiveSnapshot = Awaited<ReturnType<typeof liveSnapshot>>;
