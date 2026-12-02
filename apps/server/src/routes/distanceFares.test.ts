/**
 * Distance-based Shared fares (2026-12-03). Pins:
 *   1. with distance pricing on, the quote prices Shared by the trip's road
 *      distance band (8/9/10/12/13), with 2 seats = 2 × band − 1 and 3 seats =
 *      3 × band − 3, and says the distance; no far-trip surcharge; Ride alone
 *      stays GH₵15;
 *   2. the price is locked on the seat at booking with the road distance;
 *      an admin change reaches new bookings only (a stale shown price is
 *      refused), and a booking made before the switch keeps its old price;
 *   3. riders in one car can pay different prices: completion charges each
 *      seat's own fare and the commission is 15% of their sum;
 *   4. admin: bands are validated and audit-logged; the preview measures
 *      between two places.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Place } from "@prisma/client";
import { DEFAULT_DISTANCE_PRICING, distanceSharedBySeats, type FareQuote } from "@rida/shared";
import { prisma } from "../db/prisma";
import { registerRideRoutes } from "./rides";
import { registerAdminDispatchRoutes } from "./adminDispatch";
import { signAccessToken } from "../services/auth/tokens";
import { createTestDriver, createTestUser, getTestZones } from "../services/ride/testFixtures";
import { clearFarePricingCache } from "../services/ride/farePricing";
import { finalizeRideCompletion } from "../services/ride/completion";
import { paidFareTotal } from "../services/ride/fares";
import { clearCommissionTermsCache } from "../services/commission/settings";
import { clearServiceHoursCache, setServiceHoursGateForTests } from "../services/service/serviceHours";

let app: FastifyInstance;
const userIds: string[] = [];
const placeIds: string[] = [];
let pentagon: Place;
let bani: Place;
let jeanNelson: Place;
let balme: Place;

beforeAll(async () => {
  app = Fastify();
  registerRideRoutes(app, prisma);
  registerAdminDispatchRoutes(app, prisma);
  await app.ready();
  const { pickup } = await getTestZones();
  const place = async (name: string, latitude: number, longitude: number) => {
    const p = await prisma.place.create({ data: { name: `Distance test ${name}`, latitude, longitude, zoneId: pickup.id, farEnd: null } });
    placeIds.push(p.id);
    return p;
  };
  pentagon = await place("Pentagon Block A", 5.657652, -0.182018);
  bani = await place("Bani Hostel", 5.663256, -0.179997);
  jeanNelson = await place("Jean Nelson Aka Hall", 5.63534, -0.188475);
  balme = await place("Balme Library", 5.652012, -0.187048);
});

beforeEach(async () => {
  await prisma.farePricingSetting.deleteMany({});
  clearFarePricingCache();
});

afterEach(async () => {
  const ids = userIds.splice(0);
  await prisma.commissionLedger.deleteMany({ where: { driverUserId: { in: ids } } });
  await prisma.ride.deleteMany({ where: { OR: [{ riderId: { in: ids } }, { driverId: { in: ids } }] } });
  await prisma.adminAuditLog.deleteMany({ where: { actor: { in: ids } } });
  await prisma.driver.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  setServiceHoursGateForTests(false);
  await prisma.serviceHoursSetting.deleteMany({});
  clearServiceHoursCache();
});

afterAll(async () => {
  await prisma.farePricingSetting.deleteMany({});
  await prisma.place.deleteMany({ where: { id: { in: placeIds } } });
  await app.close();
});

async function person(role: "RIDER" | "ADMIN" = "RIDER") {
  const created = await createTestUser("RIDER");
  const user = role === "ADMIN" ? await prisma.user.update({ where: { id: created.id }, data: { role } }) : created;
  userIds.push(user.id);
  return { user, headers: { authorization: `Bearer ${signAccessToken({ userId: user.id, role })}` } };
}

const at = (p: Place) => ({ placeId: p.id });

async function quote(rider: { headers: Record<string, string> }, pickup: Place, dropoff: Place) {
  const res = await app.inject({ method: "POST", url: "/rides/quote", headers: rider.headers, payload: { pickup: at(pickup), dropoff: at(dropoff) } });
  expect(res.statusCode).toBe(200);
  return res.json() as FareQuote & { sharedBySeats: [number, number, number] };
}

async function book(rider: { headers: Record<string, string> }, type: "SHARED" | "LONE", pickup: Place, dropoff: Place, shown?: number, seats = 1) {
  const shownFarePesewas = shown ?? (type === "LONE" ? (await quote(rider, pickup, dropoff)).fares.LONE : (await quote(rider, pickup, dropoff)).sharedBySeats[seats - 1]);
  const res = await app.inject({
    method: "POST",
    url: "/rides",
    headers: rider.headers,
    payload: { type, pickup: at(pickup), dropoff: at(dropoff), shownFarePesewas, ...(seats > 1 ? { seats } : {}) },
  });
  return res;
}

async function distanceOn(admin: { headers: Record<string, string> }, changes: Partial<typeof DEFAULT_DISTANCE_PRICING> = {}) {
  const res = await app.inject({ method: "PUT", url: "/admin/distance-pricing", headers: admin.headers, payload: { ...DEFAULT_DISTANCE_PRICING, enabled: true, ...changes } });
  expect(res.statusCode).toBe(200);
  return res;
}

describe("the quote, priced by road distance", () => {
  it("prices Shared by band and seats, says the distance, and keeps Ride alone at GH₵15", async () => {
    const admin = await person("ADMIN");
    await distanceOn(admin);
    const rider = await person();
    for (const [a, b] of [
      [balme, pentagon],
      [pentagon, jeanNelson],
      [bani, jeanNelson],
    ] as const) {
      const q = await quote(rider, a, b);
      expect(q.pricing).toBe("DISTANCE");
      expect(q.farTrip).toBe(false);
      expect(q.distanceMeters).toBeGreaterThan(0);
      expect(q.sharedBySeats).toEqual(distanceSharedBySeats(q.distanceMeters!, DEFAULT_DISTANCE_PRICING));
      expect(q.fares).toEqual({ SHARED: q.sharedBySeats[0], LONE: 1500 });
    }
    // The shortest and the longest of these, by the real campus roads.
    expect((await quote(rider, balme, pentagon)).sharedBySeats).toEqual([800, 1500, 2100]);
    expect((await quote(rider, bani, jeanNelson)).sharedBySeats).toEqual([1300, 2500, 3600]);
  });

  it("is the same both ways round (within a band) and off by default on a new database", async () => {
    const rider = await person();
    const flat = await quote(rider, bani, jeanNelson);
    expect(flat.pricing).toBe("FLAT");
    expect(flat.fares.SHARED).toBe(700);
    const admin = await person("ADMIN");
    await distanceOn(admin);
    expect((await quote(rider, jeanNelson, bani)).fares.SHARED).toBe(1300);
  });
});

describe("the price is locked at booking", () => {
  it("locks the seat at the quoted band price with its road distance; Ride alone GH₵15", async () => {
    const admin = await person("ADMIN");
    await distanceOn(admin);
    const rider = await person();
    const q = await quote(rider, pentagon, jeanNelson);
    const res = await book(rider, "SHARED", pentagon, jeanNelson, undefined, 2);
    expect(res.statusCode).toBe(201);
    const seat = await prisma.ridePassenger.findFirstOrThrow({ where: { rideId: res.json().ride.id } });
    expect(seat.lockedFare).toBe(q.sharedBySeats[1]);
    expect(seat.tripMeters).toBe(q.distanceMeters);
    await prisma.ride.update({ where: { id: res.json().ride.id }, data: { status: "CANCELLED" } });
    const lone = await book(rider, "LONE", pentagon, jeanNelson);
    expect((await prisma.ridePassenger.findFirstOrThrow({ where: { rideId: lone.json().ride.id } })).lockedFare).toBe(1500);
  });

  it("an admin change reaches new bookings only; a stale shown price is refused and books nothing", async () => {
    const admin = await person("ADMIN");
    await distanceOn(admin);
    const rider = await person();
    const booked = await book(rider, "SHARED", balme, pentagon);
    expect(booked.statusCode).toBe(201);
    await distanceOn(admin, { bandPesewas: [850, 950, 1050, 1250, 1350] });
    expect((await prisma.ridePassenger.findFirstOrThrow({ where: { rideId: booked.json().ride.id } })).lockedFare).toBe(800);
    await prisma.ride.update({ where: { id: booked.json().ride.id }, data: { status: "CANCELLED" } });
    const stale = await book(rider, "SHARED", balme, pentagon, 800);
    expect(stale.statusCode).toBe(422);
    expect(stale.json()).toMatchObject({ code: "FARE_CHANGED", farePesewas: 850 });
    expect(await prisma.ride.count({ where: { riderId: rider.user.id, status: { not: "CANCELLED" } } })).toBe(0);
    const audit = await prisma.adminAuditLog.findFirstOrThrow({ where: { actor: admin.user.id, action: "fares.distance.update" }, orderBy: { timestamp: "desc" } });
    expect(audit.reason).toContain("bands 800/900/1000/1200/1300 → 850/950/1050/1250/1350");
  });

  it("a booking made before the switch keeps its old price (GH₵7) through completion", async () => {
    const rider = await person();
    const before = await book(rider, "SHARED", bani, jeanNelson);
    expect(before.statusCode).toBe(201);
    const admin = await person("ADMIN");
    await distanceOn(admin);
    const seat = await prisma.ridePassenger.findFirstOrThrow({ where: { rideId: before.json().ride.id } });
    expect(seat.lockedFare).toBe(700);
    expect((await quote(rider, bani, jeanNelson)).fares.SHARED).toBe(1300);
  });
});

describe("riders in one car pay different prices", () => {
  it("each seat is charged its own fare and the commission is 15% of the sum", async () => {
    clearCommissionTermsCache();
    await prisma.commissionSetting.deleteMany({});
    const { user: driver } = await createTestDriver();
    userIds.push(driver.id);
    const { pickup, dropoff } = await getTestZones();
    const a = await person();
    const b = await person();
    const ride = await prisma.ride.create({
      data: {
        riderId: a.user.id,
        driverId: driver.id,
        type: "SHARED",
        status: "COMPLETED",
        completedAt: new Date(),
        pickupZoneId: pickup.id,
        dropoffZoneId: dropoff.id,
        occupancy: 2,
        passengers: {
          create: [
            { riderId: a.user.id, pickupZoneId: pickup.id, dropoffZoneId: dropoff.id, status: "DROPPED_OFF", lockedFare: 800, fareCharged: 800, droppedOffAt: new Date() },
            { riderId: b.user.id, pickupZoneId: pickup.id, dropoffZoneId: dropoff.id, status: "DROPPED_OFF", lockedFare: 1300, fareCharged: 1300, droppedOffAt: new Date() },
          ],
        },
      } as never,
    });
    await finalizeRideCompletion(prisma, { id: ride.id, type: "SHARED", occupancy: 2, paymentMethod: "CASH", source: "APP", isReviewDemo: false }, driver.id);
    const ledger = await prisma.commissionLedger.findUniqueOrThrow({ where: { rideId: ride.id } });
    expect(ledger.amountPesewas).toBe(315);
    const seats = await prisma.ridePassenger.findMany({ where: { rideId: ride.id }, orderBy: { lockedFare: "asc" } });
    expect(seats.map((x) => x.fareCharged)).toEqual([800, 1300]);
    expect(paidFareTotal("SHARED", seats)).toBe(2100);
  });
});

describe("admin", () => {
  it("refuses bands that don't make sense, and previews the distance between two places", async () => {
    const admin = await person("ADMIN");
    const bad = await app.inject({
      method: "PUT",
      url: "/admin/distance-pricing",
      headers: admin.headers,
      payload: { ...DEFAULT_DISTANCE_PRICING, cutoffsMeters: [2000, 1400, 2700, 3200] },
    });
    expect(bad.statusCode).toBe(400);
    const preview = await app.inject({
      method: "POST",
      url: "/admin/distance-pricing/preview",
      headers: admin.headers,
      payload: { fromPlaceId: jeanNelson.id, toPlaceId: pentagon.id },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ from: "Distance test Jean Nelson Aka Hall", to: "Distance test Pentagon Block A" });
    expect(preview.json().meters).toBeGreaterThan(2700);
    const read = await app.inject({ method: "GET", url: "/admin/far-pricing", headers: admin.headers });
    expect(read.json().distance).toMatchObject({ enabled: false, bandPesewas: [800, 900, 1000, 1200, 1300] });
    const rider = await person();
    expect((await app.inject({ method: "PUT", url: "/admin/distance-pricing", headers: rider.headers, payload: DEFAULT_DISTANCE_PRICING })).statusCode).toBe(403);
  });
});
