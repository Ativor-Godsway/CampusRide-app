import type { PrismaClient, ScheduledBooking, ScheduledCar } from "@prisma/client";
import {
  bookingFitsCar,
  firstName,
  freeCancelUntil,
  pickupWindowFor,
  scheduleBlockedText,
  pickupLeadMinutes,
  scheduleDayClosedText,
  scheduleDayStart,
  scheduleOverlapText,
  scheduleOverlaps,
  scheduleSlots,
  scheduledOfferLabel,
  splitFare,
  SCHEDULE_DAYS,
  SCHEDULE_TOMORROW_NOTE,
  SCHEDULE_TAKE_BACK_NOTE,
  type DriverScheduledCarView,
  type GroupableBooking,
  type ScheduleOptions,
  type ScheduledBookingState,
  type ScheduledBookingView,
} from "@rida/shared";
import { readServiceHours } from "../service/serviceHours";
import { getZoneMap } from "../zones/zoneCache";
import { bookedOf, canTakeBack, estimatedPickupAt, lastGiveBacks, groupable, lockedTotal, seatsOf, stopOrder, tripMinutesFor, zoneNeighbours, type CarWithBookings } from "./core";
import { scheduleSettings } from "./settings";

const DAY_MS = 24 * 60 * 60_000;

/** "Balme Library", or "Balme Library +1" when the car has more than one place at that end. */
export function areaName(bookings: ReadonlyArray<Pick<ScheduledBooking, "pickupLabel" | "dropoffLabel">>, end: "pickup" | "dropoff", fallback = "Campus"): string {
  const names = [...new Set(bookings.map((b) => (end === "pickup" ? b.pickupLabel : b.dropoffLabel)).filter((n): n is string => Boolean(n)))];
  if (names.length === 0) return fallback;
  return names.length > 1 ? `${names[0]} +${names.length - 1}` : names[0]!;
}

/** A car as a driver sees it (an offer, the board, the Schedule tab). Never a rider's pin. */
export async function driverCarView(
  prisma: PrismaClient,
  car: CarWithBookings,
  ctx: { viewerId: string | null; held: readonly number[]; online: boolean; now: Date },
): Promise<DriverScheduledCarView> {
  const s = scheduleSettings();
  const booked = bookedOf(car);
  const zones = await getZoneMap(prisma);
  const seats = seatsOf(booked);
  const fare = lockedTotal(booked);
  const mine = ctx.viewerId !== null && car.driverId === ctx.viewerId;
  const overlap = !mine && scheduleOverlaps(car.arriveBy.getTime(), ctx.held, s);
  const canAccept = car.status === "OPEN" && car.offeredAt !== null && ctx.online && !overlap;
  // The driver's own car: riders in pickup order, each with their drop-off and a number to call.
  const ordered = stopOrder(booked);
  const people = mine
    ? new Map(
        (await prisma.user.findMany({ where: { id: { in: booked.map((b) => b.riderId) } }, select: { id: true, name: true, phone: true } })).map((u) => [u.id, u]),
      )
    : new Map<string, { name: string; phone: string }>();
  const place = (label: string | null, zoneId: string, fallback: string) => label ?? zones.get(zoneId)?.name ?? fallback;
  const riders = mine
    ? ordered.pickups.map((b) => ({
        firstName: firstName(people.get(b.riderId)?.name) || "Rider",
        seats: b.seats,
        pickupLabel: place(b.pickupLabel, b.pickupZoneId, "Pickup"),
        dropoffLabel: place(b.dropoffLabel, b.dropoffZoneId, "Drop-off"),
        coming: b.comingAt !== null,
        phone: people.get(b.riderId)?.phone ?? null,
      }))
    : [];
  return {
    carId: car.id,
    arriveBy: car.arriveBy.toISOString(),
    leaveBy: car.leaveBy?.toISOString() ?? null,
    status: car.status === "ACCEPTED" ? "ACCEPTED" : car.status === "STARTED" ? "STARTED" : "OPEN",
    seats,
    carSeats: s.carSeats,
    farePesewas: fare,
    driverSharePesewas: splitFare(fare).driverShare,
    pickupArea: areaName(booked, "pickup", zones.get(booked[0]?.pickupZoneId ?? "")?.name),
    dropoffArea: areaName(booked, "dropoff", zones.get(booked[0]?.dropoffZoneId ?? "")?.name),
    label: scheduledOfferLabel(car.arriveBy.getTime(), seats, fare),
    mine,
    canAccept,
    note: mine || canAccept ? null : overlap ? scheduleOverlapText(s) : !ctx.online ? "Go online to accept." : null,
    riders,
    dropoffOrder: mine ? [...new Set(ordered.dropoffs.map((b) => place(b.dropoffLabel, b.dropoffZoneId, "Drop-off")))] : [],
    route: booked.length > 0 && ordered.meters !== null ? { pickups: new Set(booked.map((b) => b.pickupLabel)).size, dropoffs: new Set(booked.map((b) => b.dropoffLabel)).size, meters: Math.round(ordered.meters) } : null,
    rideId: car.rideId,
  };
}

/**
 * The driver's Schedule tab (and the board's scheduled cars): their own
 * cars, then open offered ones by time; and tomorrow's booked cars, for
 * planning only (not offered until their day: @rida/shared offersOpenFrom).
 */
export async function driverSchedule(prisma: PrismaClient, driverUserId: string, now: Date = new Date()) {
  const tomorrowStart = new Date(scheduleDayStart(now.getTime()) + DAY_MS);
  const [driver, held, open, planning] = await Promise.all([
    prisma.driver.findUnique({ where: { userId: driverUserId }, select: { isOnline: true, isApproved: true, user: { select: { isReviewDemo: true } } } }),
    prisma.scheduledCar.findMany({
      where: { driverId: driverUserId, status: "ACCEPTED" },
      include: { bookings: { where: { status: "BOOKED" }, orderBy: { createdAt: "asc" } } },
      orderBy: { arriveBy: "asc" },
    }),
    prisma.scheduledCar.findMany({
      where: { status: "OPEN", offeredAt: { not: null }, arriveBy: { gt: now } },
      include: { bookings: { where: { status: "BOOKED" }, orderBy: { createdAt: "asc" } } },
      orderBy: { arriveBy: "asc" },
    }),
    prisma.scheduledCar.findMany({
      where: { status: "OPEN", offeredAt: null, arriveBy: { gte: tomorrowStart, lt: new Date(tomorrowStart.getTime() + DAY_MS) }, bookings: { some: { status: "BOOKED" } } },
      include: { bookings: { where: { status: "BOOKED" }, orderBy: { createdAt: "asc" } } },
      orderBy: { arriveBy: "asc" },
    }),
  ]);
  const online = Boolean(driver?.isApproved && driver.isOnline);
  // Cars this driver gave back and may take again (not offered right now, or offered: either way they show).
  // (Upcoming open cars first, then their give-backs: both small sets.)
  const upcomingOpen = await prisma.scheduledCar.findMany({
    where: { status: "OPEN", driverId: null, arriveBy: { gt: now, lt: new Date(tomorrowStart.getTime() + DAY_MS) } },
    include: { bookings: { where: { status: "BOOKED" }, orderBy: { createdAt: "asc" } } },
  });
  const lastBack = await lastGiveBacks(prisma, upcomingOpen.map((c) => c.id));
  const backCars = upcomingOpen.filter((c) => c.bookings.length > 0 && canTakeBack(c, driverUserId, lastBack.get(c.id), now));
  const takeBackIds = new Set(backCars.map((c) => c.id));
  // Review demo drivers never see real riders' cars.
  const openCars = driver?.user.isReviewDemo
    ? []
    : [...open, ...backCars.filter((c) => !open.some((o) => o.id === c.id))].sort((a, b) => a.arriveBy.getTime() - b.arriveBy.getTime());
  const planningCars = driver?.user.isReviewDemo ? [] : planning;
  const heldTimes = held.map((c) => c.arriveBy.getTime());
  const ctx = { viewerId: driverUserId, held: heldTimes, online, now };
  return {
    online,
    mine: await Promise.all(held.map((c) => driverCarView(prisma, c, ctx))),
    open: await Promise.all(
      openCars.map(async (c) => {
        const view = await driverCarView(prisma, c, ctx);
        if (!takeBackIds.has(c.id)) return view;
        const overlap = scheduleOverlaps(c.arriveBy.getTime(), heldTimes, scheduleSettings());
        return {
          ...view,
          takeBack: true,
          canAccept: online && !overlap,
          note: overlap ? scheduleOverlapText(scheduleSettings()) : !online ? "Go online to take it back." : SCHEDULE_TAKE_BACK_NOTE,
        };
      }),
    ),
    tomorrow: await Promise.all(
      planningCars.map(async (c) => ({ ...(await driverCarView(prisma, c, ctx)), canAccept: false, note: SCHEDULE_TOMORROW_NOTE })),
    ),
    serverTime: now.toISOString(),
  };
}

function stateOf(booking: ScheduledBooking, car: ScheduledCar): ScheduledBookingState {
  if (booking.status === "STARTED") return "DRIVER_ON_THE_WAY";
  if (booking.status === "LIVE") return "FINDING_DRIVER";
  if (car.status === "ACCEPTED") return "CAR_CONFIRMED";
  return "WAITING_FOR_RIDERS";
}

/** A rider's booking as their Home card shows it. */
export async function riderBookingView(
  prisma: PrismaClient,
  booking: ScheduledBooking & { car: ScheduledCar & { bookings: ScheduledBooking[] } },
  now: Date = new Date(),
): Promise<ScheduledBookingView> {
  const s = scheduleSettings();
  const car = booking.car;
  const inCar = car.bookings.filter((b) => b.status === "BOOKED" || b.status === "STARTED");
  const driver = car.driverId
    ? await prisma.user.findUnique({
        where: { id: car.driverId },
        select: { name: true, driver: { select: { carColor: true, carMake: true, carModel: true, plate: true, photoUrl: true } } },
      })
    : null;
  const zones = await getZoneMap(prisma);
  const window = car.leaveBy ? pickupWindowFor(car.leaveBy.getTime(), inCar.length, s) : null;
  const booked = car.bookings.filter((b) => b.status === "BOOKED");
  const pickupAround =
    booking.status === "BOOKED" && (car.status === "OPEN" || car.status === "ACCEPTED")
      ? await estimatedPickupAt(prisma, car, booked.length > 0 ? booked : [booking])
      : (car.leaveBy ?? null);
  return {
    id: booking.id,
    carId: car.id,
    arriveBy: booking.arriveBy.toISOString(),
    status: booking.status,
    state: stateOf(booking, car),
    seats: booking.seats,
    farePesewas: booking.lockedFare,
    carSeatsTaken: seatsOf(inCar),
    carSeats: s.carSeats,
    pickupLabel: booking.pickupLabel ?? zones.get(booking.pickupZoneId)?.name ?? "Your pickup",
    dropoffLabel: booking.dropoffLabel ?? zones.get(booking.dropoffZoneId)?.name ?? "Your drop-off",
    driver: driver
      ? {
          firstName: firstName(driver.name) || "Your driver",
          carColor: driver.driver?.carColor ?? null,
          carMake: driver.driver?.carMake ?? null,
          carModel: driver.driver?.carModel ?? null,
          plate: driver.driver?.plate ?? null,
          photoUrl: driver.driver?.photoUrl ?? null,
        }
      : null,
    pickupWindow: window ? { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString() } : null,
    freeCancelUntil: new Date(freeCancelUntil(booking.arriveBy.getTime(), s)).toISOString(),
    pickupAround: pickupAround?.toISOString() ?? null,
    coming: booking.comingAt !== null,
    rideId: booking.rideId,
    serverTime: now.toISOString(),
  };
}

/**
 * The rider's upcoming scheduled ride, if any: a booking waiting for its car,
 * or one whose trip has started and whose pickup is still to come (the card
 * then says "Driver on the way").
 */
export async function riderUpcomingBooking(prisma: PrismaClient, riderId: string, now: Date = new Date()): Promise<ScheduledBookingView | null> {
  const booking = await prisma.scheduledBooking.findFirst({
    where: {
      riderId,
      OR: [
        { status: "BOOKED" },
        { status: "STARTED", arriveBy: { gt: new Date(now.getTime() - 60 * 60_000) } },
      ],
    },
    include: { car: { include: { bookings: true } } },
    orderBy: { arriveBy: "asc" },
  });
  if (!booking) return null;
  if (booking.status === "STARTED") {
    const seat = booking.ridePassengerId
      ? await prisma.ridePassenger.findUnique({ where: { id: booking.ridePassengerId }, select: { status: true } })
      : null;
    if (!seat || (seat.status !== "WAITING" && seat.status !== "ARRIVED")) return null;
  }
  return riderBookingView(prisma, booking, now);
}

/**
 * The schedule screen for a trip: today's and tomorrow's slots (Accra days,
 * each day by its own service hours), each with
 * the seats already going the rider's way in cars with room for their party
 * ("9:00 · 2 going") and a car with a driver they can join ("Join Kofi's car").
 */
export async function scheduleOptionsFor(
  prisma: PrismaClient,
  input: { riderId: string; candidate: GroupableBooking; sharedBySeats: [number, number, number]; farTrip: boolean },
  now: Date = new Date(),
): Promise<ScheduleOptions> {
  const s = scheduleSettings();
  const [{ settings: service }, user, neighbours] = await Promise.all([
    readServiceHours(prisma),
    prisma.user.findUnique({ where: { id: input.riderId }, select: { scheduleBlockedUntil: true } }),
    zoneNeighbours(prisma),
  ]);
  const blocked = user?.scheduleBlockedUntil && user.scheduleBlockedUntil > now ? user.scheduleBlockedUntil : null;
  const slots = scheduleSlots(service, s, now.getTime());
  const dayStart = scheduleDayStart(now.getTime());
  const c = input.candidate;
  const trip = await tripMinutesFor(prisma, [
    {
      pickupZoneId: c.pickup.zoneId,
      pickupLat: c.pickup.latitude ?? null,
      pickupLng: c.pickup.longitude ?? null,
      dropoffZoneId: c.dropoff.zoneId,
      dropoffLat: c.dropoff.latitude ?? null,
      dropoffLng: c.dropoff.longitude ?? null,
      seats: c.seats,
    },
  ]);
  const cars = await prisma.scheduledCar.findMany({
    where: { status: { in: ["OPEN", "ACCEPTED"] }, arriveBy: { gte: now, lt: new Date(dayStart + 2 * DAY_MS) } },
    include: { bookings: { where: { status: "BOOKED" } }, driver: { select: { name: true } } },
  });
  const byTime = new Map<number, typeof cars>();
  for (const c of cars) {
    // The rider's own booking doesn't count as someone going their way.
    if (c.bookings.some((b) => b.riderId === input.riderId)) continue;
    byTime.set(c.arriveBy.getTime(), [...(byTime.get(c.arriveBy.getTime()) ?? []), c]);
  }
  return {
    enabled: s.enabled,
    blockedUntil: blocked?.toISOString() ?? null,
    blockedText: blocked ? scheduleBlockedText(blocked.getTime(), s) : null,
    days: SCHEDULE_DAYS.map((day, i) => ({
      day,
      // No times at all that day (tomorrow isn't an operating day, or CampusRide is closed then).
      closedText: slots[day].length === 0 ? scheduleDayClosedText(day, dayStart + i * DAY_MS) : null,
      slots: slots[day].map((slot) => {
        const fitting = (byTime.get(slot.arriveBy) ?? []).filter((c) => bookingFitsCar(input.candidate, c.bookings.map(groupable), neighbours, s));
        // After the cutoff only a car with a driver that hasn't left yet can be joined.
        const joinable = fitting.find(
          (c) => c.status === "ACCEPTED" && (slot.bookable || (c.leaveBy !== null && c.leaveBy.getTime() > now.getTime())),
        );
        return {
          arriveBy: new Date(slot.arriveBy).toISOString(),
          bookable: slot.bookable || (joinable !== undefined && slot.arriveBy > now.getTime()),
          going: fitting.reduce((sum, c) => sum + seatsOf(c.bookings), 0),
          join: joinable
            ? { carId: joinable.id, driverFirstName: firstName(joinable.driver?.name) || "Your driver", seatsLeft: s.carSeats - seatsOf(joinable.bookings) }
            : null,
        };
      }),
    })),
    sharedBySeats: input.sharedBySeats,
    farTrip: input.farTrip,
    settings: {
      slotMinutes: s.slotMinutes,
      bookingCutoffMinutes: s.bookingCutoffMinutes,
      freeCancelMinutes: s.freeCancelMinutes,
      carSeats: s.carSeats,
      strikesToBlock: s.strikesToBlock,
      blockDays: s.blockDays,
    },
    pickupLeadMinutes: pickupLeadMinutes(trip, s),
    serverTime: now.toISOString(),
  };
}
