import type { PrismaClient } from "@prisma/client";
import { seatFare } from "../ride/fares";
import { cancelledBy } from "../admin/facts";
import { isTestAccount } from "../admin/kpis";
import { isStagingServer } from "../../lib/stagingMode";

/**
 * The investor's live requests feed: every ride request of one Ghana day,
 * what happened to it and when — and NOTHING personal. No rider or driver
 * name, phone, plate or photo, no exact pickup or drop-off point (place
 * names only), no notes, chats or ratings, no account ids. A driver appears
 * as a stable code: "Driver 7" is the 7th driver account ever created, so
 * the same person has the same code every day.
 *
 * Test, staging and review-demo accounts are left out in production, as the
 * KPIs leave them out; on the staging server they are all there is, so they
 * stay.
 */

export type FeedStatus =
  | "searching"
  | "accepted"
  | "picked_up"
  | "completed"
  | "cancelled_rider"
  | "cancelled_driver"
  | "cancelled_admin"
  | "no_driver";

export const FEED_STATUSES: readonly FeedStatus[] = ["searching", "accepted", "picked_up", "completed", "cancelled_rider", "cancelled_driver", "cancelled_admin", "no_driver"];

export const FEED_STATUS_LABELS: Record<FeedStatus, string> = {
  searching: "Searching",
  accepted: "Accepted",
  picked_up: "Picked up",
  completed: "Completed",
  cancelled_rider: "Cancelled by rider",
  cancelled_driver: "Cancelled by driver",
  cancelled_admin: "Cancelled by CampusRide",
  no_driver: "No driver found",
};

export interface FeedRow {
  /** An opaque number for this row on this page, not a database id. */
  ref: string;
  requestedAt: string;
  type: "LONE" | "SHARED";
  booking: "LIVE" | "SCHEDULED";
  pickup: string;
  dropoff: string;
  seats: number;
  /** Pesewas: what the rider paid (completed) or was quoted. */
  farePesewas: number | null;
  fareFinal: boolean;
  status: FeedStatus;
  statusLabel: string;
  driver: string | null;
  /** When each stage happened (null: it didn't, or not yet). */
  times: {
    requested: string;
    accepted: string | null;
    driverArrived: string | null;
    pickedUp: string | null;
    completed: string | null;
    cancelled: string | null;
    noDriver: string | null;
  };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** "Driver N" for every driver account, by when it was created (stable; deleted accounts keep their number). */
export async function driverCodes(prisma: PrismaClient): Promise<Map<string, string>> {
  const drivers = await prisma.user.findMany({ where: { role: "DRIVER", isReviewDemo: false }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return new Map(drivers.map((d, i) => [d.id, `Driver ${i + 1}`]));
}

const SEAT = { id: true, riderId: true, seats: true, status: true, lockedFare: true, fareCharged: true, arrivedAt: true, pickedUpAt: true, droppedOffAt: true, createdAt: true } as const;

/** The day's requests (newest first), with counts per status. `day` is Ghana time ("YYYY-MM-DD"). */
export async function requestsFeed(prisma: PrismaClient, from: Date, to: Date, status: FeedStatus | null = null) {
  const keepTests = isStagingServer();
  const rides = await prisma.ride.findMany({
    where: { createdAt: { gte: from, lt: to }, isReviewDemo: false },
    orderBy: { createdAt: "desc" },
    take: 2_000,
    select: {
      id: true,
      type: true,
      status: true,
      booking: true,
      createdAt: true,
      matchedAt: true,
      completedAt: true,
      cancelledAt: true,
      noDriverFoundAt: true,
      cancelReason: true,
      mergedIntoRideId: true,
      riderId: true,
      driverId: true,
      occupancy: true,
      pickupLabel: true,
      dropoffLabel: true,
      pickupZone: { select: { name: true } },
      dropoffZone: { select: { name: true } },
      passengers: { select: SEAT },
      // Only to leave test accounts out; never sent.
      rider: { select: { phone: true, name: true, isReviewDemo: true } },
    },
  });
  const kept = keepTests ? rides : rides.filter((r) => !isTestAccount(r.rider));
  const mergedIds = [...new Set(kept.map((r) => r.mergedIntoRideId).filter((x): x is string => x !== null))];
  const targets = mergedIds.length
    ? await prisma.ride.findMany({ where: { id: { in: mergedIds } }, select: { id: true, driverId: true, status: true, completedAt: true, passengers: { select: SEAT } } })
    : [];
  const targetById = new Map(targets.map((t) => [t.id, t]));
  const seatIds = [...kept.flatMap((r) => r.passengers.map((p) => p.id)), ...targets.flatMap((t) => t.passengers.map((p) => p.id))];
  const driverCancelled = new Set(
    (seatIds.length ? await prisma.driverCancellation.findMany({ where: { ridePassengerId: { in: seatIds } }, select: { ridePassengerId: true } }) : []).map((d) => d.ridePassengerId),
  );
  const codes = await driverCodes(prisma);

  const rows: FeedRow[] = kept.map((r, index) => {
    const merged = r.cancelReason === "MERGED_INTO_ANOTHER_RIDE" && r.mergedIntoRideId ? targetById.get(r.mergedIntoRideId) : undefined;
    const seatsOn = merged ? merged.passengers : r.passengers;
    const own = seatsOn.filter((p) => p.riderId === r.riderId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    const driverId = merged ? merged.driverId : r.driverId;

    let s: FeedStatus;
    if (r.status === "CANCELLED" && !merged) {
      const by = cancelledBy(r);
      s = r.cancelReason === "NO_DRIVERS_AVAILABLE" ? "no_driver" : r.cancelReason === "ADMIN_CANCELLED" ? "cancelled_admin" : by === "driver" ? "cancelled_driver" : "cancelled_rider";
    } else if (own?.status === "DROPPED_OFF" || (!own && r.status === "COMPLETED")) {
      s = "completed";
    } else if (own?.status === "PICKED_UP" || (!own && r.status === "IN_PROGRESS")) {
      s = "picked_up";
    } else if (own?.status === "CANCELLED") {
      s = driverCancelled.has(own.id) ? "cancelled_driver" : "cancelled_rider";
    } else if (r.status === "REQUESTED" || r.status === "AWAITING_RIDER_DECISION") {
      s = "searching";
    } else {
      s = "accepted";
    }

    const final = s === "completed";
    const fare = own ? seatFare(r.type, own) : null;
    return {
      ref: String(kept.length - index),
      requestedAt: r.createdAt.toISOString(),
      type: r.type,
      booking: r.booking === "LIVE" ? "LIVE" : "SCHEDULED",
      pickup: r.pickupLabel ?? r.pickupZone.name,
      dropoff: r.dropoffLabel ?? r.dropoffZone.name,
      seats: own?.seats ?? r.occupancy,
      farePesewas: fare,
      fareFinal: final,
      status: s,
      statusLabel: FEED_STATUS_LABELS[s],
      driver: driverId ? (codes.get(driverId) ?? "Driver") : null,
      times: {
        requested: r.createdAt.toISOString(),
        accepted: iso(merged ? (own?.createdAt ?? r.cancelledAt) : r.matchedAt),
        driverArrived: iso(own?.arrivedAt),
        pickedUp: iso(own?.pickedUpAt),
        completed: s === "completed" ? iso(own?.droppedOffAt ?? (merged ? merged.completedAt : r.completedAt)) : null,
        cancelled: s.startsWith("cancelled") ? iso(own?.status === "CANCELLED" && !r.cancelledAt ? null : r.cancelledAt) : null,
        noDriver: s === "no_driver" ? iso(r.noDriverFoundAt ?? r.cancelledAt) : null,
      },
    };
  });

  const counts = Object.fromEntries(FEED_STATUSES.map((k) => [k, 0])) as Record<FeedStatus, number>;
  for (const row of rows) counts[row.status] += 1;
  return {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    counts,
    statuses: FEED_STATUSES.map((k) => ({ status: k, label: FEED_STATUS_LABELS[k] })),
    requests: status ? rows.filter((row) => row.status === status) : rows,
  };
}
