/**
 * The investor portal never sends anything personal. Real-looking names,
 * phone numbers, plates, exact GPS points and notes are put in the database,
 * then every investor endpoint is called as an INVESTOR and its whole answer
 * is searched for them, and for any field named like personal data.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import { prisma } from "../db/prisma";
import { registerAllRoutes } from "./index";
import { DummyOtpService } from "../services/otp/DummyOtpService";
import { DummyPaymentService } from "../services/payment/DummyPaymentService";
import { getTestZones } from "../services/ride/testFixtures";
import { createPortalSession } from "../services/portal/sessions";
import { clearAdminCache } from "../services/admin/cache";
import { PERSONAL_KEYS, privacyGuard } from "./investor";

let app: FastifyInstance;
let token: string;
const userIds: string[] = [];
let portalId: string;
const rideIds: string[] = [];
let scheduledCarId: string | null = null;

/** A real-looking (not test-range) number: +233 24 …, unique per run. */
const phone = () => `+23324${String(Math.floor(1_000_000 + Math.random() * 8_999_999))}`;

const RIDER = { name: "Akosua Privatename", phone: phone(), emergencyContactName: "Mama Secret", emergencyContactPhone: phone() };
const DRIVER = { name: "Kwabena Hiddenname", phone: phone() };
const PLATE = "GR 7319-25";
const PIN = { lat: 5.651234, lng: -0.187654 };

beforeAll(async () => {
  app = Fastify();
  registerAllRoutes(app, prisma, { otpService: new DummyOtpService(), paymentService: new DummyPaymentService() });
  await app.ready();
  const { pickup, dropoff } = await getTestZones();
  const rider = await prisma.user.create({ data: { ...RIDER, role: "RIDER" } });
  const driver = await prisma.user.create({ data: { ...DRIVER, role: "DRIVER", driver: { create: { plate: PLATE, carMake: "Toyota", carModel: "Vitz", carColor: "Blue", isApproved: true, photoUrl: "https://res.cloudinary.com/x/secret-face.jpg" } } } });
  userIds.push(rider.id, driver.id);
  // Every ride inside today (Ghana = UTC), even just after midnight: the feed shows one day.
  const startOfToday = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const now = Math.max(Date.now(), startOfToday + 40 * 60_000);
  const base = { riderId: rider.id, pickupZoneId: pickup.id, dropoffZoneId: dropoff.id, pickupLat: PIN.lat, pickupLng: PIN.lng, dropoffLat: PIN.lat + 0.01, dropoffLng: PIN.lng, pickupLabel: "Night Market", dropoffLabel: "Main Library", pickupNote: "blue gate near room 14B" };
  const seat = (status: "DROPPED_OFF" | "WAITING" | "PICKED_UP" | "CANCELLED") => ({
    create: [{ riderId: rider.id, pickupZoneId: pickup.id, dropoffZoneId: dropoff.id, status, lockedFare: 700, fareCharged: status === "DROPPED_OFF" ? 700 : null, pickupLat: PIN.lat, pickupLng: PIN.lng, pickupNote: "blue gate near room 14B", pickedUpAt: status === "DROPPED_OFF" || status === "PICKED_UP" ? new Date(now - 20 * 60_000) : null, droppedOffAt: status === "DROPPED_OFF" ? new Date(now - 10 * 60_000) : null }],
  });
  const rides = await Promise.all([
    prisma.ride.create({ data: { ...base, type: "SHARED", status: "COMPLETED", driverId: driver.id, createdAt: new Date(now - 30 * 60_000), matchedAt: new Date(now - 29 * 60_000), completedAt: new Date(now - 10 * 60_000), passengers: seat("DROPPED_OFF") } }),
    prisma.ride.create({ data: { ...base, type: "LONE", status: "CANCELLED", cancelReason: "RIDER_CANCELLED", riderCancelReason: "CHANGED_PLANS", riderCancelNote: "my boyfriend Yaw came", cancelledAt: new Date(now - 5 * 60_000), createdAt: new Date(now - 6 * 60_000), passengers: seat("CANCELLED") } }),
    prisma.ride.create({ data: { ...base, type: "SHARED", status: "CANCELLED", cancelReason: "NO_DRIVERS_AVAILABLE", noDriverFoundAt: new Date(now - 2 * 60_000), cancelledAt: new Date(now - 2 * 60_000), createdAt: new Date(now - 4 * 60_000), passengers: seat("CANCELLED") } }),
    prisma.ride.create({ data: { ...base, type: "SHARED", status: "IN_PROGRESS", driverId: driver.id, matchedAt: new Date(now - 60_000), createdAt: new Date(now - 90_000), passengers: seat("PICKED_UP") } }),
  ]);
  rideIds.push(...rides.map((r) => r.id));
  // A scheduled ride for tomorrow (Overview's "Tomorrow's scheduled rides"), with the rider's pins and note.
  const tomorrow10 = new Date(startOfToday + 24 * 60 * 60_000 + 10 * 60 * 60_000);
  const schedCar = await prisma.scheduledCar.create({ data: { arriveBy: tomorrow10 } });
  scheduledCarId = schedCar.id;
  await prisma.scheduledBooking.create({
    data: { carId: schedCar.id, riderId: rider.id, arriveBy: tomorrow10, seats: 2, lockedFare: 1400, pickupZoneId: pickup.id, dropoffZoneId: dropoff.id, pickupLat: PIN.lat, pickupLng: PIN.lng, pickupLabel: "Night Market", dropoffLabel: "Main Library", pickupNote: "blue gate near room 14B" },
  });
  await prisma.rating.create({ data: { rideId: rides[0]!.id, raterId: rider.id, rateeId: driver.id, stars: 5, comment: "Kwabena drives well, call me 0241112223" } }).catch(() => undefined);
  const investor = await prisma.portalUser.create({ data: { name: "Isaac Investor", phone: phone(), role: "INVESTOR", passwordHash: "scrypt$x", passwordSetAt: new Date(), createdBy: rider.id } });
  portalId = investor.id;
  token = (await createPortalSession(prisma, investor.id, { ip: null, userAgent: null })).token;
  clearAdminCache();
});

afterAll(async () => {
  if (scheduledCarId) {
    await prisma.scheduledRideEvent.deleteMany({ where: { carId: scheduledCarId } });
    await prisma.scheduledCar.deleteMany({ where: { id: scheduledCarId } });
  }
  await prisma.rating.deleteMany({ where: { rideId: { in: rideIds } } });
  await prisma.ride.deleteMany({ where: { id: { in: rideIds } } });
  await prisma.driver.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.adminAuditLog.deleteMany({ where: { actor: portalId } });
  await prisma.portalUser.deleteMany({ where: { id: portalId } });
  await app.close();
});

/** Every way a phone number might be written. */
function phoneForms(p: string): string[] {
  const local = p.slice(4);
  return [p, local, `0${local}`, `233${local}`, local.slice(-7)];
}

function forbidden(): string[] {
  return [
    RIDER.name, "Akosua", "Privatename", DRIVER.name, "Kwabena", "Hiddenname", RIDER.emergencyContactName,
    ...phoneForms(RIDER.phone), ...phoneForms(DRIVER.phone), ...phoneForms(RIDER.emergencyContactPhone),
    PLATE, "7319", String(PIN.lat), String(PIN.lng), "5.65123", "0.18765", "secret-face",
    "room 14B", "boyfriend", "0241112223",
    ...userIds, ...rideIds,
  ];
}

async function investorGet(url: string) {
  const res = await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
  expect(res.statusCode, `${url}: ${res.body.slice(0, 200)}`).toBe(200);
  return res.body;
}

describe("investor answers carry no personal data", () => {
  const from = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
  const to = new Date(Date.now() + 60 * 60_000).toISOString();
  const urls = [
    "/investor/requests",
    "/investor/requests?status=completed",
    `/investor/kpis?from=${from}&to=${to}`,
    `/investor/supply-demand?from=${from}&to=${to}`,
    `/investor/cancellations?from=${from}&to=${to}`,
    `/investor/refused-bookings?from=${from}&to=${to}`,
    "/investor/scheduled-tomorrow",
    "/finance/summary",
    "/finance/entries",
  ];

  it.each(urls)("%s", async (url) => {
    const body = await investorGet(url);
    for (const needle of forbidden()) expect(body.includes(needle), `${url} contains "${needle}"`).toBe(false);
    if (url.startsWith("/investor")) expect(PERSONAL_KEYS.test(body), `${url} has a personal field`).toBe(false);
  });

  it("the feed shows what happened, with stage times and a driver code", async () => {
    const feed = JSON.parse(await investorGet("/investor/requests")) as { requests: Array<Record<string, unknown>>; counts: Record<string, number> };
    const mine = feed.requests.filter((r) => r.pickup === "Night Market" && r.dropoff === "Main Library");
    expect(mine.map((r) => r.status).sort()).toEqual(["cancelled_rider", "completed", "no_driver", "picked_up"]);
    const done = mine.find((r) => r.status === "completed")!;
    expect(done).toMatchObject({ seats: 1, farePesewas: 700, type: "SHARED" });
    expect(done.driver).toMatch(/^Driver \d+$/);
    expect((done.times as Record<string, string | null>).pickedUp).not.toBeNull();
    expect((done.times as Record<string, string | null>).completed).not.toBeNull();
    // The same driver, the same code.
    expect(mine.find((r) => r.status === "picked_up")!.driver).toBe(done.driver);
    expect(Object.keys(done).sort()).toEqual(["booking", "driver", "dropoff", "fareFinal", "farePesewas", "pickup", "ref", "requestedAt", "seats", "status", "statusLabel", "times", "type"]);
  });

  it("the Scheduled page and a car's timeline: riders as Rider 1, no names, phones, notes or ids", async () => {
    const tomorrow = new Date(Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) + 24 * 60 * 60_000).toISOString().slice(0, 10);
    // A reason and a personal note on a second, cancelled booking.
    const second = await prisma.scheduledBooking.create({
      data: { carId: scheduledCarId!, riderId: userIds[0]!, arriveBy: (await prisma.scheduledCar.findUniqueOrThrow({ where: { id: scheduledCarId! } })).arriveBy, seats: 1, lockedFare: 700, pickupZoneId: (await getTestZones()).pickup.id, dropoffZoneId: (await getTestZones()).dropoff.id, status: "CANCELLED", cancelReason: "OTHER", cancelNote: "my boyfriend Yaw came", cancelledAt: new Date() },
    });
    await prisma.scheduledRideEvent.create({ data: { carId: scheduledCarId!, bookingId: second.id, kind: "RIDER_CANCELLED", detail: "free OTHER" } });
    await prisma.scheduledRideEvent.create({ data: { carId: scheduledCarId!, kind: "DRIVER_CANCELLED", detail: userIds[1]! } });
    for (const url of [`/investor/scheduled?day=${tomorrow}`, `/investor/scheduled/cars/${scheduledCarId}`]) {
      const body = await investorGet(url);
      for (const needle of forbidden()) expect(body.includes(needle), `${url} contains "${needle}"`).toBe(false);
      expect(PERSONAL_KEYS.test(body), `${url} has a personal field`).toBe(false);
      expect(body).toContain("Rider 1");
      expect(body.includes("cancelNote"), `${url} has the note`).toBe(false);
    }
    const day = JSON.parse(await investorGet(`/investor/scheduled?day=${tomorrow}`)) as { cars: Array<{ id: string; bookings: Array<Record<string, unknown>> }> };
    const car = day.cars.find((c) => c.id === scheduledCarId)!;
    expect(car.bookings.map((b) => b.riderLabel)).toEqual(["Rider 1", "Rider 2"]);
    expect(car.bookings.every((b) => !("rider" in b))).toBe(true);
    const detail = JSON.parse(await investorGet(`/investor/scheduled/cars/${scheduledCarId}`)) as { timeline: Array<{ what: string }> };
    expect(detail.timeline.map((t) => t.what)).toEqual(expect.arrayContaining(["Rider 2 cancelled: Other (free)", "The driver gave the car back"]));
  });

  it("tomorrow's scheduled rides: counts, times and zones, no names", async () => {
    const body = JSON.parse(await investorGet("/investor/scheduled-tomorrow")) as { bookings: number; seats: number; rows: Array<Record<string, unknown>> };
    expect(body.bookings).toBeGreaterThanOrEqual(1);
    const row = body.rows.find((r) => r.carId === scheduledCarId)!;
    expect(row).toMatchObject({ seats: 2, bookings: 1 });
    expect(Object.keys(row).sort()).toEqual(["accepted", "arriveBy", "bookings", "carId", "dropoffZone", "pickupAround", "pickupZone", "seats"]);
  });

  it("a personal field in an investor answer is refused before it is sent", async () => {
    const fake = { statusCode: 200, code(c: number) { fake.statusCode = c; return fake; } };
    const reply = fake as unknown as FastifyReply;
    const request = { log: { error: () => undefined }, routeOptions: { url: "/investor/x" } } as unknown as FastifyRequest;
    const out = await privacyGuard(request, reply, JSON.stringify({ rows: [{ phone: "+233241234567" }] }));
    expect(fake.statusCode).toBe(500);
    expect(String(out)).not.toContain("233");
  });

  it("the investor can't open admin routes", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/rides", headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(401);
  });
});
