import type { PrismaClient, ScheduledBooking, ScheduledCar } from "@prisma/client";
import { SCHEDULED_CANCEL_REASON_LABELS, scheduleClock } from "@rida/shared";
import { getZoneMap } from "../zones/zoneCache";
import { estimatedPickupAt, lockedTotal, seatsOf, stopOrder } from "./core";

/**
 * Admin site → Scheduled (2026-11-30): every scheduled car of one Accra day
 * with its riders (who is sharing with whom), each booking's story, and a
 * car's full timeline. Two views from one place:
 *
 * - `people: true` (ADMIN, /admin routes): riders' and drivers' names and
 *   phone numbers, the rider's cancel note.
 * - `people: false` (the investor, /investor routes): NO names, phone numbers,
 *   notes or account ids at all: riders are "Rider 1", "Rider 2" within the
 *   car, drivers "the driver". The investor routes' privacyGuard refuses any
 *   answer that slips one in anyway.
 */

const DAY_MS = 24 * 60 * 60_000;

export const SCHEDULED_BOOKING_STATUSES = ["WAITING", "ACCEPTED", "ON_THE_WAY", "PICKED_UP", "COMPLETED", "CANCELLED", "NO_SHOW", "LIVE", "NO_DRIVER"] as const;
export type ScheduledBookingStatusKey = (typeof SCHEDULED_BOOKING_STATUSES)[number];

const STATUS_WORDS: Record<ScheduledBookingStatusKey, string> = {
  WAITING: "Waiting for a driver",
  ACCEPTED: "Driver accepted",
  ON_THE_WAY: "Driver on the way",
  PICKED_UP: "Picked up",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  NO_SHOW: "No-show",
  LIVE: "Sent to live requests",
  NO_DRIVER: "Live request: no driver found",
};

const CAR_WORDS: Record<ScheduledCar["status"], string> = {
  OPEN: "Waiting for a driver",
  ACCEPTED: "Driver accepted",
  STARTED: "Trip started",
  LIVE: "Sent to live requests",
  CANCELLED: "Cancelled",
};

interface Person {
  id: string;
  name: string;
  phone: string;
}

export interface AdminScheduledBooking {
  id: string;
  bookedAt: string;
  arriveBy: string;
  from: string;
  to: string;
  seats: number;
  pricePesewas: number;
  status: ScheduledBookingStatusKey;
  statusLabel: string;
  cancelReason: string | null;
  cancelledAt: string | null;
  lateCancel: boolean;
  pickedUpAt: string | null;
  droppedOffAt: string | null;
  /** "Rider 1": always (the investor's only way to tell riders apart). */
  riderLabel: string;
  /** Admin only. */
  rider?: Person;
  cancelNote?: string | null;
  /** Admin only: who drove a booking that became a live request. */
  liveDriver?: Person | null;
}

export interface AdminScheduledCar {
  id: string;
  arriveBy: string;
  /** The driver's leave-by once accepted, else the estimate (start of the pickup window). */
  pickupAround: string | null;
  status: ScheduledCar["status"];
  statusLabel: string;
  seats: number;
  pricePesewas: number;
  acceptedAt: string | null;
  acceptedVia: string | null;
  givenBack: number;
  takenBack: number;
  liveReason: string | null;
  rideId: string | null;
  /** Admin only: the driver who holds (or held) it. */
  driver?: Person | null;
  bookings: AdminScheduledBooking[];
}

type CarRow = ScheduledCar & { bookings: ScheduledBooking[] };

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

/** What happened to a booking, from the booking, its seat on the trip (or its live request), and the log. */
function bookingStatus(
  b: ScheduledBooking,
  car: CarRow,
  seat: { status: string; pickedUpAt: Date | null; droppedOffAt: Date | null; rideStatus: string; cancelReason: string | null } | null,
  removed: boolean,
): { status: ScheduledBookingStatusKey; label: string } {
  if (b.noShowAt) return { status: "NO_SHOW", label: STATUS_WORDS.NO_SHOW };
  if (b.status === "CANCELLED") {
    const why = b.cancelReason ? (SCHEDULED_CANCEL_REASON_LABELS[b.cancelReason as keyof typeof SCHEDULED_CANCEL_REASON_LABELS] ?? b.cancelReason) : removed ? "taken off (on another ride)" : "no reason given";
    return { status: "CANCELLED", label: `Cancelled · ${why}${b.lateCancel ? " · late (strike)" : ""}` };
  }
  if (b.status === "BOOKED") return car.status === "ACCEPTED" ? { status: "ACCEPTED", label: STATUS_WORDS.ACCEPTED } : { status: "WAITING", label: STATUS_WORDS.WAITING };
  if (seat) {
    if (seat.status === "DROPPED_OFF") return { status: "COMPLETED", label: STATUS_WORDS.COMPLETED };
    if (seat.status === "PICKED_UP") return { status: "PICKED_UP", label: STATUS_WORDS.PICKED_UP };
    if (seat.status === "CANCELLED") {
      if (b.status === "LIVE" && seat.cancelReason === "NO_DRIVERS_AVAILABLE") return { status: "NO_DRIVER", label: STATUS_WORDS.NO_DRIVER };
      return { status: "CANCELLED", label: `Cancelled on the trip${b.lateCancel ? " · late (strike)" : ""}` };
    }
    if (b.status === "LIVE" && seat.rideStatus === "REQUESTED") return { status: "LIVE", label: `${STATUS_WORDS.LIVE} · finding a driver` };
    return { status: "ON_THE_WAY", label: seat.status === "ARRIVED" ? "Driver arrived" : STATUS_WORDS.ON_THE_WAY };
  }
  return b.status === "LIVE" ? { status: "LIVE", label: STATUS_WORDS.LIVE } : { status: "ON_THE_WAY", label: STATUS_WORDS.ON_THE_WAY };
}

/** Builds the cars (with their bookings) as the page shows them. */
async function viewCars(prisma: PrismaClient, cars: CarRow[], people: boolean): Promise<AdminScheduledCar[]> {
  if (cars.length === 0) return [];
  const carIds = cars.map((c) => c.id);
  const bookings = cars.flatMap((c) => c.bookings);
  const rideIds = [...new Set(bookings.map((b) => b.rideId).filter((id): id is string => Boolean(id)))];
  const [zones, events, seats, users] = await Promise.all([
    getZoneMap(prisma),
    prisma.scheduledRideEvent.findMany({ where: { carId: { in: carIds }, kind: { in: ["DRIVER_CANCELLED", "TAKEN_BACK", "REMOVED"] } }, select: { carId: true, kind: true, bookingId: true } }),
    rideIds.length
      ? prisma.ridePassenger.findMany({
          where: { rideId: { in: rideIds } },
          select: { riderId: true, rideId: true, status: true, pickedUpAt: true, droppedOffAt: true, ride: { select: { status: true, cancelReason: true, driverId: true } } },
        })
      : Promise.resolve([]),
    people
      ? prisma.user.findMany({
          where: { id: { in: [...new Set([...bookings.map((b) => b.riderId), ...cars.map((c) => c.driverId).filter((id): id is string => Boolean(id))])] } },
          select: { id: true, name: true, phone: true },
        })
      : Promise.resolve([]),
  ]);
  const liveDriverIds = people ? [...new Set(seats.map((s) => s.ride.driverId).filter((id): id is string => Boolean(id)))] : [];
  const more = liveDriverIds.length ? await prisma.user.findMany({ where: { id: { in: liveDriverIds } }, select: { id: true, name: true, phone: true } }) : [];
  const person = new Map([...users, ...more].map((u) => [u.id, u]));
  const place = (label: string | null, zoneId: string) => label ?? zones.get(zoneId)?.name ?? "Unknown place";

  const out: AdminScheduledCar[] = [];
  for (const car of cars) {
    const kept = car.bookings.filter((b) => b.status !== "CANCELLED");
    const booked = car.bookings.filter((b) => b.status === "BOOKED");
    // Riders in pickup order (as the driver sees them), the cancelled after.
    const ordered = [...stopOrder(kept).pickups, ...car.bookings.filter((b) => b.status === "CANCELLED")];
    const pickupAround = car.status === "OPEN" || car.status === "ACCEPTED" ? (booked.length ? await estimatedPickupAt(prisma, car, booked) : null) : car.leaveBy;
    const count = (kind: string) => events.filter((e) => e.carId === car.id && e.kind === kind).length;
    const view: AdminScheduledCar = {
      id: car.id,
      arriveBy: car.arriveBy.toISOString(),
      pickupAround: iso(pickupAround),
      status: car.status,
      statusLabel: CAR_WORDS[car.status],
      seats: seatsOf(kept),
      pricePesewas: lockedTotal(kept),
      acceptedAt: iso(car.acceptedAt),
      acceptedVia: car.acceptedVia,
      givenBack: count("DRIVER_CANCELLED"),
      takenBack: count("TAKEN_BACK"),
      liveReason: car.liveReason,
      rideId: car.rideId,
      bookings: ordered.map((b, i) => {
        const s = b.rideId ? seats.find((x) => x.rideId === b.rideId && x.riderId === b.riderId) : undefined;
        const seat = s ? { status: s.status, pickedUpAt: s.pickedUpAt, droppedOffAt: s.droppedOffAt, rideStatus: s.ride.status, cancelReason: s.ride.cancelReason } : null;
        const removed = events.some((e) => e.kind === "REMOVED" && e.bookingId === b.id);
        const { status, label } = bookingStatus(b, car, seat, removed);
        const row: AdminScheduledBooking = {
          id: b.id,
          bookedAt: b.createdAt.toISOString(),
          arriveBy: b.arriveBy.toISOString(),
          from: place(b.pickupLabel, b.pickupZoneId),
          to: place(b.dropoffLabel, b.dropoffZoneId),
          seats: b.seats,
          pricePesewas: b.lockedFare,
          status,
          statusLabel: label,
          cancelReason: b.cancelReason ? (SCHEDULED_CANCEL_REASON_LABELS[b.cancelReason as keyof typeof SCHEDULED_CANCEL_REASON_LABELS] ?? b.cancelReason) : null,
          cancelledAt: iso(b.cancelledAt),
          lateCancel: b.lateCancel,
          pickedUpAt: iso(seat?.pickedUpAt),
          droppedOffAt: iso(seat?.droppedOffAt),
          riderLabel: `Rider ${i + 1}`,
        };
        if (people) {
          const u = person.get(b.riderId);
          row.rider = { id: b.riderId, name: u?.name ?? "Rider", phone: u?.phone ?? "" };
          row.cancelNote = b.cancelNote;
          const liveDriver = b.status === "LIVE" && s?.ride.driverId ? person.get(s.ride.driverId) : undefined;
          row.liveDriver = liveDriver ? { id: liveDriver.id, name: liveDriver.name, phone: liveDriver.phone } : null;
        }
        return row;
      }),
    };
    if (people) {
      const d = car.driverId ? person.get(car.driverId) : undefined;
      view.driver = d ? { id: d.id, name: d.name, phone: d.phone } : null;
    }
    out.push(view);
  }
  return out;
}

/** One Accra day's cars, by arrive-by time. */
export async function scheduledCarsForDay(prisma: PrismaClient, from: Date, opts: { people: boolean }): Promise<AdminScheduledCar[]> {
  const cars = await prisma.scheduledCar.findMany({
    where: { arriveBy: { gte: from, lt: new Date(from.getTime() + DAY_MS) }, bookings: { some: {} } },
    include: { bookings: { orderBy: { createdAt: "asc" } } },
    orderBy: [{ arriveBy: "asc" }, { createdAt: "asc" }],
  });
  return viewCars(prisma, cars, opts.people);
}

export interface TimelineEntry {
  at: string;
  what: string;
}

/**
 * Everything that happened to one car, oldest first: bookings and joins,
 * offers, accepts, give-backs and take-backs, reminders, cancels (with the
 * reason), strikes, the start, pickups and drop-offs, live requests.
 * Names for the admin; "Rider 2" and "the driver" for the investor.
 */
export async function scheduledCarDetail(prisma: PrismaClient, carId: string, opts: { people: boolean }): Promise<{ car: AdminScheduledCar; timeline: TimelineEntry[] } | null> {
  const row = await prisma.scheduledCar.findUnique({ where: { id: carId }, include: { bookings: { orderBy: { createdAt: "asc" } } } });
  if (!row) return null;
  const [car] = await viewCars(prisma, [row], opts.people);
  const events = await prisma.scheduledRideEvent.findMany({ where: { carId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const who = (bookingId: string | null): string => {
    const b = car!.bookings.find((x) => x.id === bookingId);
    if (!b) return "A rider";
    return opts.people && b.rider ? `${b.rider.name} (${b.riderLabel})` : b.riderLabel;
  };
  const driverIds = [...new Set(events.filter((e) => e.kind === "DRIVER_CANCELLED" || e.kind === "TAKEN_BACK").map((e) => e.detail).filter((d): d is string => Boolean(d)))];
  const drivers = opts.people && driverIds.length ? new Map((await prisma.user.findMany({ where: { id: { in: driverIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name])) : new Map<string, string>();
  const acceptedBy = opts.people && car!.driver ? car!.driver.name : "The driver";
  const driverName = (id: string | null) => (opts.people && id ? (drivers.get(id) ?? "A driver") : "The driver");
  const via: Record<string, string> = { POPUP: "the pop-up", BOARD: "the board", SCHEDULE: "the Schedule tab" };

  const words = (e: (typeof events)[number]): string | null => {
    const detail = e.detail ?? "";
    switch (e.kind) {
      case "BOOKED":
        return `${who(e.bookingId)} booked (${detail}), a new car`;
      case "JOINED":
        return `${who(e.bookingId)} joined the car (${detail})`;
      case "OFFERED":
        return `Offered to drivers (${detail})`;
      case "ACCEPTED":
        return `${acceptedBy} accepted${via[detail] ? ` from ${via[detail]}` : ""}`;
      case "DRIVER_CANCELLED":
        return `${driverName(e.detail)} gave the car back`;
      case "TAKEN_BACK":
        return `${driverName(e.detail)} took the car back`;
      case "PICKUP_REMINDER":
        return `${who(e.bookingId)} got the 30-minute reminder (pickup ${e.detail ? scheduleClock(e.detail) : "soon"})`;
      case "RIDER_CANCELLED": {
        const [when, reason] = detail.split(" ");
        const label = reason ? (SCHEDULED_CANCEL_REASON_LABELS[reason as keyof typeof SCHEDULED_CANCEL_REASON_LABELS] ?? reason) : null;
        return when === "trip"
          ? `${who(e.bookingId)} cancelled on the trip (a strike)`
          : `${who(e.bookingId)} cancelled${label ? `: ${label}` : ""} (${when === "late" ? "late, a strike" : "free"})`;
      }
      case "STRIKE":
        return `${who(e.bookingId)} got a strike (${detail === "NO_SHOW" ? "no-show" : "late cancel"})`;
      case "BLOCKED":
        return `${who(e.bookingId)} can't schedule for a while (${detail})`;
      case "NO_SHOW":
        return `${who(e.bookingId)} didn't show at the pickup`;
      case "REMOVED":
        return `${who(e.bookingId)} was taken off (on another ride)`;
      case "STARTED":
        return "The trip started (the driver set off)";
      case "CAR_TO_LIVE":
        return `Sent to live requests (${({ ONE_SEAT: "one rider", NO_DRIVER: "no driver took it", DRIVER_BUSY: "driver still on a trip", LATE: "late" } as Record<string, string>)[detail] ?? detail})`;
      case "TO_LIVE":
        return `${who(e.bookingId)} became a live request`;
      case "CAR_CANCELLED":
        return "The car was cancelled (no riders left)";
      default:
        return null;
    }
  };
  const timeline: TimelineEntry[] = events.flatMap((e) => {
    const what = words(e);
    return what ? [{ at: e.createdAt.toISOString(), what }] : [];
  });
  for (const b of car!.bookings) {
    if (b.pickedUpAt) timeline.push({ at: b.pickedUpAt, what: `${who(b.id)} was picked up` });
    if (b.droppedOffAt) timeline.push({ at: b.droppedOffAt, what: `${who(b.id)} was dropped off` });
  }
  timeline.sort((a, b) => a.at.localeCompare(b.at));
  return { car: car!, timeline };
}
