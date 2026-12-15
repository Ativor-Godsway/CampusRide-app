/**
 * Next trip offers (services/ride/nextTrip.ts): when no driver is free, a
 * request is offered to EVERY eligible busy driver at once as their next
 * trip (first to accept wins, the others' pop-ups close); accepted, it is
 * queued and starts the moment their current trip ends.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { Zone } from "@prisma/client";

const push = vi.hoisted(() => ({ sent: [] as Array<{ kind: string; userIds: readonly string[] }> }));
vi.mock("../push/pushService", async (original) => ({
  ...(await original<typeof import("../push/pushService")>()),
  isPushEnabled: () => true,
  sendPush: vi.fn(async (_p: unknown, input: { kind: string; userIds: readonly string[] }) => {
    push.sent.push({ kind: input.kind, userIds: input.userIds });
    return 1;
  }),
}));

import { prisma } from "../../db/prisma";
import * as rideSocket from "../../realtime/rideSocket";
import { DRIVER_EVENTS } from "@rida/shared";
import { signAccessToken } from "../auth/tokens";
import { createTestDriver, createTestUser, getThreeTestZones } from "./testFixtures";
import { broadcastRide, claimIfOpen } from "./dispatch";
import {
  acceptNextTrip,
  expireNextTripOffer,
  hasQueuedNextTrip,
  markNextTripAppForTests,
  nextTripOfferedTo,
  resetNextTripForTests,
  sweepNextTrips,
} from "./nextTrip";
import { carsThatFitRequest, requestsForDriver } from "./requestFit";
import { processTimeouts } from "./timeouts";
import { searchStatusOf } from "./searchStatus";
import { setNextTripForTests } from "./searchWindow";
import { applyPassengerTransition } from "./rideService";
import { clearAdminCache } from "../admin/cache";
import { registerDriverRoutes } from "../../routes/driver";
import { registerRideRoutes } from "../../routes/rides";
import { registerAdminDispatchRoutes } from "../../routes/adminDispatch";
import { registerAdminDashboardRoutes } from "../../routes/adminDashboard";
import { registerAdminRoutes } from "../../routes/admin";

let zones: { pickup: Zone; adjacent: Zone; distant: Zone };
const users: string[] = [];
let app: FastifyInstance;

/** Points on campus: the pickup's zone centre is the reference; SOUTH is far from it. */
const NORTH = { latitude: 5.664, longitude: -0.183 };
const SOUTH = { latitude: 5.643, longitude: -0.19 };

const auth = (id: string, role: "DRIVER" | "RIDER" | "ADMIN") => ({ authorization: `Bearer ${signAccessToken({ userId: id, role })}` });
const reload = (id: string) => prisma.ride.findUniqueOrThrow({ where: { id }, include: { passengers: true } });
const near = () => ({ latitude: zones.pickup.latitude + 0.0004, longitude: zones.pickup.longitude });

async function rider() {
  const u = await createTestUser("RIDER");
  users.push(u.id);
  return u;
}

/** A live driver whose app shows next trips, at `at` (default: the pickup zone). */
async function driver(at?: { latitude: number; longitude: number }, opts: { app?: boolean } = {}) {
  const { user } = await createTestDriver({ isOnline: true, isApproved: true, currentZoneId: zones.pickup.id });
  const p = at ?? { latitude: zones.pickup.latitude, longitude: zones.pickup.longitude };
  await prisma.driver.update({ where: { userId: user.id }, data: { lastLat: p.latitude, lastLng: p.longitude } });
  if (opts.app !== false) markNextTripAppForTests(user.id);
  users.push(user.id);
  return user;
}

/**
 * The driver's current trip, ending at `to`: a Ride alone trip under way
 * (default), or a Shared car with `seats` taken (4: full).
 */
async function currentTrip(
  driverId: string,
  opts: { to: { latitude: number; longitude: number }; type?: "LONE" | "SHARED"; seats?: number; status?: "MATCHED" | "IN_PROGRESS" },
) {
  const r = await rider();
  const status = opts.status ?? "IN_PROGRESS";
  const seats = opts.seats ?? 1;
  return prisma.ride.create({
    data: {
      riderId: r.id,
      driverId,
      type: opts.type ?? "LONE",
      status,
      matchedAt: new Date(),
      departedAt: status === "IN_PROGRESS" ? new Date() : null,
      pickupZoneId: zones.pickup.id,
      dropoffZoneId: zones.adjacent.id,
      occupancy: seats,
      pickupLat: zones.pickup.latitude,
      pickupLng: zones.pickup.longitude,
      dropoffLat: opts.to.latitude,
      dropoffLng: opts.to.longitude,
      passengers: {
        create: {
          riderId: r.id,
          pickupZoneId: zones.pickup.id,
          dropoffZoneId: zones.adjacent.id,
          status: status === "IN_PROGRESS" ? "PICKED_UP" : "WAITING",
          lockedFare: 700,
          seats,
          pickupLat: zones.pickup.latitude,
          pickupLng: zones.pickup.longitude,
          dropoffLat: opts.to.latitude,
          dropoffLng: opts.to.longitude,
        },
      },
    },
    include: { passengers: true },
  });
}

/** A new live request near the pickup zone's centre, going north (not yet broadcast). */
async function request(opts: { type?: "LONE" | "SHARED" } = {}) {
  const r = await rider();
  const pickup = near();
  return prisma.ride.create({
    data: {
      riderId: r.id,
      type: opts.type ?? "SHARED",
      status: "REQUESTED",
      broadcastStartedAt: new Date(),
      pickupZoneId: zones.pickup.id,
      dropoffZoneId: zones.adjacent.id,
      pickupLat: pickup.latitude,
      pickupLng: pickup.longitude,
      dropoffLat: NORTH.latitude,
      dropoffLng: NORTH.longitude,
      passengers: {
        create: {
          riderId: r.id,
          pickupZoneId: zones.pickup.id,
          dropoffZoneId: zones.adjacent.id,
          status: "WAITING",
          lockedFare: 700,
          pickupLat: pickup.latitude,
          pickupLng: pickup.longitude,
          dropoffLat: NORTH.latitude,
          dropoffLng: NORTH.longitude,
        },
      },
    },
  });
}

/** A busy driver whose trip ends next to the pickup, with `req` offered and accepted as their next trip. */
async function queuedOn(type: "LONE" | "SHARED" = "SHARED") {
  const d = await driver();
  const trip = await currentTrip(d.id, { to: near() });
  const req = await request({ type });
  await broadcastRide(prisma, req.id);
  expect(nextTripOfferedTo(req.id)).toEqual([d.id]);
  const accept = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/accept`, headers: auth(d.id, "DRIVER"), payload: {} });
  expect(accept.statusCode).toBe(200);
  return { d, trip, req, accept: accept.json() };
}

beforeAll(async () => {
  zones = await getThreeTestZones();
  app = Fastify();
  registerDriverRoutes(app, prisma);
  registerRideRoutes(app, prisma);
  registerAdminDispatchRoutes(app, prisma);
  registerAdminDashboardRoutes(app, prisma);
  registerAdminRoutes(app, prisma);
  await app.ready();
});

beforeEach(async () => {
  setNextTripForTests(true);
  resetNextTripForTests();
  push.sent = [];
  // "No driver is free" must mean none on campus: every other driver goes offline.
  await prisma.driver.updateMany({ data: { isOnline: false } });
});

afterAll(async () => {
  setNextTripForTests(false);
  resetNextTripForTests();
  await prisma.ride.deleteMany({ where: { OR: [{ riderId: { in: users } }, { driverId: { in: users } }, { nextTripDriverId: { in: users } }] } });
  await prisma.dispatchSetting.deleteMany({});
  await prisma.adminAuditLog.deleteMany({ where: { actor: { in: users } } });
  await prisma.driver.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await app.close();
});

describe("fallback only", () => {
  it("a free driver gets the request as usual: no next-trip offer", async () => {
    const busy = await driver();
    await currentTrip(busy.id, { to: near() });
    const free = await driver();
    const req = await request();
    const offered = await broadcastRide(prisma, req.id);
    expect(offered.map((d) => d.userId)).toContain(free.id);
    expect(nextTripOfferedTo(req.id)).toEqual([]);
    expect(await reload(req.id)).toMatchObject({ nextTripOfferUntil: null, nextTripDriverId: null });
  });

  it("nobody free but a Shared car with space: the car gets it to add, AND the other busy drivers get it as a next trip, at once", async () => {
    // Before 2026-12-02 one car with space was enough to skip next trips: if it
    // ignored the pop-up the request sat with that one driver (2 Dec, 09:18).
    const roomy = await driver();
    await currentTrip(roomy.id, { to: NORTH, type: "SHARED", status: "MATCHED" });
    const busy = await driver();
    await currentTrip(busy.id, { to: near() });
    const req = await request({ type: "SHARED" });
    const offered = await broadcastRide(prisma, req.id);
    expect(offered.map((d) => d.userId)).toEqual([roomy.id]);
    // The car it fits isn't offered it twice.
    expect(nextTripOfferedTo(req.id)).toEqual([busy.id]);
  });

  it.each(["LONE", "SHARED"] as const)("%s request, nobody free and no space: offered to a busy driver as their next trip", async (type) => {
    const busy = await driver();
    // A full Shared car: no space for anyone.
    await currentTrip(busy.id, { to: near(), type: "SHARED", seats: 4 });
    const req = await request({ type });
    expect(await broadcastRide(prisma, req.id)).toEqual([]);
    const held = await reload(req.id);
    expect(nextTripOfferedTo(req.id)).toEqual([busy.id]);
    expect(held.nextTripOfferUntil!.getTime()).toBeGreaterThan(Date.now());
    // Free drivers could still take it: it stays open.
    expect(held).toMatchObject({ status: "REQUESTED", driverId: null, nextTripDriverId: null });
    await vi.waitFor(() => expect(push.sent.some((p) => p.kind === "NEXT_TRIP_OFFER" && p.userIds.includes(busy.id))).toBe(true));
  });

  it("switched off (the default): nobody is offered a next trip", async () => {
    setNextTripForTests(false);
    const busy = await driver();
    await currentTrip(busy.id, { to: near() });
    const req = await request();
    await broadcastRide(prisma, req.id);
    expect(nextTripOfferedTo(req.id)).toEqual([]);
    expect((await reload(req.id)).nextTripOfferUntil).toBeNull();
  });

  it("a driver whose app can't show next trips is never offered one", async () => {
    const old = await driver(undefined, { app: false });
    await currentTrip(old.id, { to: near() });
    const req = await request();
    await broadcastRide(prisma, req.id);
    expect(nextTripOfferedTo(req.id)).toEqual([]);
  });
});

describe("every busy driver at once", () => {
  it("several busy drivers all get the next-trip offer at the same time, each with their own pickup estimate", async () => {
    const emit = vi.spyOn(rideSocket, "emitToDrivers").mockImplementation(() => {});
    try {
      const endsNear = await driver(SOUTH);
      await currentTrip(endsNear.id, { to: near() });
      const endsFar = await driver();
      await currentTrip(endsFar.id, { to: SOUTH });
      const middle = await driver();
      await currentTrip(middle.id, { to: { latitude: (SOUTH.latitude + zones.pickup.latitude) / 2 + 0.004, longitude: zones.pickup.longitude } });

      const req = await request({ type: "LONE" });
      await broadcastRide(prisma, req.id);
      expect(nextTripOfferedTo(req.id).sort()).toEqual([endsNear.id, endsFar.id, middle.id].sort());

      // One pop-up each, for this request, all with the same closing time.
      const offers = emit.mock.calls.filter(([, event]) => event === DRIVER_EVENTS.NEXT_TRIP_OFFER);
      expect(offers.map(([ids]) => ids[0]).sort()).toEqual([endsNear.id, endsFar.id, middle.id].sort());
      const payloads = offers.map(([, , p]) => p as { rideId: string; expiresAt: number; minutesToPickup: number });
      expect(new Set(payloads.map((p) => p.rideId))).toEqual(new Set([req.id]));
      expect(new Set(payloads.map((p) => p.expiresAt)).size).toBe(1);
      await vi.waitFor(() =>
        expect(push.sent.filter((p) => p.kind === "NEXT_TRIP_OFFER").flatMap((p) => p.userIds).sort()).toEqual([endsNear.id, endsFar.id, middle.id].sort()),
      );

      // Each driver's app (GET /driver/next-trip) shows it.
      for (const id of [endsNear.id, endsFar.id, middle.id]) {
        const state = (await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(id, "DRIVER") })).json();
        expect(state.offer).toMatchObject({ rideId: req.id });
      }
      expect(await prisma.rideOffer.count({ where: { rideId: req.id } })).toBe(3);
    } finally {
      emit.mockRestore();
    }
  });

  it("first to accept wins: it is queued on them, the others' pop-ups close and their accept is refused", async () => {
    const a = await driver();
    await currentTrip(a.id, { to: near() });
    const b = await driver();
    await currentTrip(b.id, { to: SOUTH });
    const c = await driver();
    await currentTrip(c.id, { to: SOUTH });
    const req = await request();
    await broadcastRide(prisma, req.id);
    expect(nextTripOfferedTo(req.id)).toHaveLength(3);

    const emit = vi.spyOn(rideSocket, "emitToDrivers").mockImplementation(() => {});
    try {
      // b, not the soonest, answers first.
      const first = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/accept`, headers: auth(b.id, "DRIVER"), payload: {} });
      expect(first.statusCode).toBe(200);
      expect(await reload(req.id)).toMatchObject({ status: "REQUESTED", driverId: null, nextTripDriverId: b.id, nextTripOfferUntil: null });
      expect(nextTripOfferedTo(req.id)).toEqual([]);

      // a and c hear at once that it closed (their pop-up refetches and goes).
      const closed = emit.mock.calls.filter(([, event, p]) => event === DRIVER_EVENTS.NEXT_TRIP_CHANGED && (p as { change: string }).change === "OFFER_CLOSED");
      expect(closed.map(([ids]) => ids[0]).sort()).toEqual([a.id, c.id].sort());
      for (const id of [a.id, c.id]) {
        const state = (await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(id, "DRIVER") })).json();
        expect(state).toEqual({ offer: null, queued: null });
      }

      // A late tap from a: refused, and it stays b's.
      const late = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/accept`, headers: auth(a.id, "DRIVER"), payload: {} });
      expect(late.statusCode).toBe(409);
      expect(late.json().error).toMatch(/taken by another driver/i);
      expect((await reload(req.id)).nextTripDriverId).toBe(b.id);
    } finally {
      emit.mockRestore();
    }
  });

  it("two accepts at the same instant: exactly one wins", async () => {
    const a = await driver();
    await currentTrip(a.id, { to: near() });
    const b = await driver();
    await currentTrip(b.id, { to: near() });
    const req = await request();
    await broadcastRide(prisma, req.id);
    const results = await Promise.allSettled([acceptNextTrip(prisma, req.id, a.id), acceptNextTrip(prisma, req.id, b.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = (await reload(req.id)).nextTripDriverId;
    expect([a.id, b.id]).toContain(winner);
  });

  it("a free driver can still take it while the next-trip pop-ups are open; they close", async () => {
    const busy = await driver();
    await currentTrip(busy.id, { to: near() });
    const req = await request({ type: "LONE" });
    await broadcastRide(prisma, req.id);
    expect(nextTripOfferedTo(req.id)).toEqual([busy.id]);

    const free = await driver();
    const claim = await app.inject({ method: "POST", url: `/rides/${req.id}/claim`, headers: auth(free.id, "DRIVER"), payload: {} });
    expect(claim.statusCode).toBe(200);
    expect(await reload(req.id)).toMatchObject({ status: "MATCHED", driverId: free.id });
    await vi.waitFor(() => expect(nextTripOfferedTo(req.id)).toEqual([]));
    const late = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/accept`, headers: auth(busy.id, "DRIVER"), payload: {} });
    expect(late.statusCode).toBe(409);
  });

  it("a decline takes only that driver out; when the round runs out, busy drivers not yet offered it get the next round", async () => {
    const a = await driver();
    await currentTrip(a.id, { to: near() });
    const b = await driver();
    await currentTrip(b.id, { to: SOUTH });
    const req = await request();
    await broadcastRide(prisma, req.id);
    expect(nextTripOfferedTo(req.id).sort()).toEqual([a.id, b.id].sort());

    const no = await app.inject({ method: "POST", url: `/rides/${req.id}/reject`, headers: auth(a.id, "DRIVER"), payload: { reason: "DECLINED" } });
    expect(no.statusCode).toBe(200);
    await vi.waitFor(() => expect(nextTripOfferedTo(req.id)).toEqual([b.id]));

    // Someone else starts a trip meanwhile.
    const later = await driver();
    await currentTrip(later.id, { to: near() });
    expect(await expireNextTripOffer(prisma, req.id)).toBe(false); // not yet
    expect(await expireNextTripOffer(prisma, req.id, new Date(Date.now() + 60_000))).toBe(true);
    // b had it already, a declined: only the newcomer.
    expect(nextTripOfferedTo(req.id)).toEqual([later.id]);
  });
});

describe("queued", () => {
  it("accepting queues it: hidden from other drivers, never runs out, the rider sees the estimate", async () => {
    const { d, req, accept } = await queuedOn();
    expect(accept.queued).toMatchObject({ rideId: req.id, pickupName: expect.any(String), farePesewas: 700 });
    expect(accept.queued.minutesToPickup).toBeGreaterThanOrEqual(1);
    const row = await reload(req.id);
    expect(row).toMatchObject({ status: "REQUESTED", driverId: null, nextTripDriverId: d.id, nextTripOfferUntil: null });
    expect(row.nextTripQueuedAt).not.toBeNull();

    // Another driver comes free: it isn't theirs to see or take.
    const other = await driver();
    expect((await requestsForDriver(prisma, other.id)).map((r) => r.id)).not.toContain(req.id);
    expect(await claimIfOpen(prisma, req.id, other.id)).toBeNull();

    // Its search window passes: still queued.
    await processTimeouts(prisma, new Date(Date.now() + 60 * 60_000), { rideIds: [req.id] });
    expect((await reload(req.id)).status).toBe("REQUESTED");

    // The rider: who's coming, no minutes (15 Dec).
    const status = await searchStatusOf(prisma, req.id);
    expect(status?.status.nextTrip).toEqual({ driver: expect.objectContaining({ firstName: expect.any(String) }) });

    const state = (await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json();
    expect(state).toMatchObject({ offer: null, queued: { rideId: req.id } });
  });

  it("the driver it is queued on gets the rider's phone at once (accept and GET); the offer never carried it", async () => {
    const d = await driver();
    await currentTrip(d.id, { to: near() });
    const req = await request();
    const riderPhone = (await prisma.user.findUniqueOrThrow({ where: { id: req.riderId } })).phone;
    const offers = vi.spyOn(rideSocket, "emitToDrivers");
    try {
      await broadcastRide(prisma, req.id);
      const offer = offers.mock.calls.find(([, event]) => event === DRIVER_EVENTS.NEXT_TRIP_OFFER)?.[2];
      expect(offer).toBeDefined();
      expect(JSON.stringify(offer)).not.toContain(riderPhone);
    } finally {
      offers.mockRestore();
    }
    const before = (await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json();
    expect(JSON.stringify(before)).not.toContain(riderPhone);

    const accept = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/accept`, headers: auth(d.id, "DRIVER"), payload: {} });
    expect(accept.statusCode).toBe(200);
    expect(accept.json().queued).toMatchObject({ rideId: req.id, riderPhone });
    const state = (await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json();
    expect(state.queued).toMatchObject({ rideId: req.id, riderPhone });

    // Another driver never sees it.
    const other = await driver();
    expect(JSON.stringify((await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(other.id, "DRIVER") })).json())).not.toContain(riderPhone);
  });

  it("the rider gets the driver card (first name, car, plate, photo, phone) and no minutes, only while it is queued", async () => {
    const { d, trip, req } = await queuedOn("LONE");
    const u = await prisma.user.findUniqueOrThrow({ where: { id: d.id }, include: { driver: true } });
    const res = await app.inject({ method: "GET", url: `/rides/${req.id}/search-status`, headers: auth(req.riderId, "RIDER") });
    expect(res.statusCode).toBe(200);
    const next = res.json().status.nextTrip;
    expect(next).toEqual({
      driver: {
        firstName: u.name.trim().split(/\s+/)[0],
        phone: u.phone,
        carMake: u.driver!.carMake,
        carModel: u.driver!.carModel,
        carColor: u.driver!.carColor,
        plate: u.driver!.plate,
        photoUrl: u.driver!.photoUrl,
      },
    });
    // No minutes anywhere in the rider's status.
    expect(next).not.toHaveProperty("minutesToPickup");
    expect(JSON.stringify(res.json())).not.toMatch(/minutesToPickup|EtaMin/);

    // It starts: an ordinary trip now, and the search status (and its card) goes.
    const seat = trip.passengers[0]!;
    await app.inject({ method: "POST", url: `/rides/${trip.id}/passengers/${seat.id}/dropoff`, headers: auth(d.id, "DRIVER"), payload: {} });
    await vi.waitFor(async () => expect((await reload(req.id)).status).toBe("MATCHED"));
    expect(await searchStatusOf(prisma, req.id)).toBeNull();
  });

  it("one queued next trip per driver: no further offers, and a second accept is refused", async () => {
    const { d } = await queuedOn();
    expect(await hasQueuedNextTrip(prisma, d.id)).toBe(true);
    const second = await request();
    await broadcastRide(prisma, second.id);
    expect(nextTripOfferedTo(second.id)).toEqual([]);

    // The accept refuses a second one.
    const res = await app.inject({ method: "POST", url: `/rides/${second.id}/next-trip/accept`, headers: auth(d.id, "DRIVER"), payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("NEXT_TRIP_ALREADY_QUEUED");
    expect((await reload(second.id)).nextTripDriverId).toBeNull();
  });

  it("no new Shared riders join the current car once a next trip is queued", async () => {
    // A Shared car with space; nobody free; the next trip queued on it directly.
    const d = await driver();
    const car = await currentTrip(d.id, { to: NORTH, type: "SHARED", status: "MATCHED" });
    const queued = await request({ type: "LONE" });
    await prisma.ride.update({ where: { id: queued.id }, data: { nextTripDriverId: d.id, nextTripQueuedAt: new Date() } });

    const fits = await request({ type: "SHARED" });
    expect(await carsThatFitRequest(prisma, { ...fits, passengers: [] })).not.toContain(d.id);
    expect(await requestsForDriver(prisma, d.id)).toEqual([]);
    const add = await app.inject({ method: "POST", url: `/rides/${car.id}/add-passenger`, headers: auth(d.id, "DRIVER"), payload: { requestRideId: fits.id } });
    expect(add.statusCode).toBe(409);
    expect(add.json().code).toBe("NEXT_TRIP_QUEUED");
    expect((await reload(fits.id)).status).toBe("REQUESTED");
    const fill = (await app.inject({ method: "GET", url: `/rides/${car.id}/fill-suggestions`, headers: auth(d.id, "DRIVER") })).json();
    expect(fill.suggestions).toEqual([]);
  });

  it("the rider cancels for free (no strike) and the driver is free of it", async () => {
    const { d, req } = await queuedOn();
    const res = await app.inject({ method: "POST", url: `/rides/${req.id}/cancel`, headers: auth(req.riderId, "RIDER"), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(await reload(req.id)).toMatchObject({ status: "CANCELLED", cancelReason: "RIDER_CANCELLED" });
    expect(await prisma.scheduleStrike.count({ where: { riderId: req.riderId } })).toBe(0);
    expect(await hasQueuedNextTrip(prisma, d.id)).toBe(false);
    // The rider's phone goes with it.
    expect((await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json()).toEqual({ offer: null, queued: null });
  });

  it("given back: normal search again (a fresh window), never offered to that driver again — the next busy driver is", async () => {
    const { d, req } = await queuedOn();
    const nextBusy = await driver();
    await currentTrip(nextBusy.id, { to: SOUTH });
    const before = (await reload(req.id)).broadcastStartedAt!;
    await new Promise((r) => setTimeout(r, 5));

    const riderPhone = (await prisma.user.findUniqueOrThrow({ where: { id: req.riderId } })).phone;
    expect((await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json().queued.riderPhone).toBe(riderPhone);

    const res = await app.inject({ method: "POST", url: `/rides/${req.id}/next-trip/give-back`, headers: auth(d.id, "DRIVER"), payload: {} });
    expect(res.statusCode).toBe(200);
    // Given back: the driver no longer has the rider's phone.
    expect(JSON.stringify((await app.inject({ method: "GET", url: "/driver/next-trip", headers: auth(d.id, "DRIVER") })).json())).not.toContain(riderPhone);
    const row = await reload(req.id);
    expect(row).toMatchObject({ status: "REQUESTED", driverId: null, nextTripDriverId: null, nextTripQueuedAt: null });
    expect(row.broadcastStartedAt!.getTime()).toBeGreaterThan(before.getTime());
    expect(await prisma.rideRejection.findUnique({ where: { rideId_driverUserId: { rideId: req.id, driverUserId: d.id } } })).toMatchObject({ reason: "DECLINED" });
    expect(nextTripOfferedTo(req.id)).toEqual([nextBusy.id]);

    // A driver who comes free now gets it in their list like any request.
    const free = await driver();
    expect((await requestsForDriver(prisma, free.id)).map((r) => r.id)).toContain(req.id);
  });
});

describe("the next trip starts after the current one", () => {
  it("the last drop-off completes the trip and the queued request becomes the driver's trip (acceptedVia next_trip)", async () => {
    const { d, trip, req } = await queuedOn("LONE");
    const seat = trip.passengers[0]!;
    const drop = await app.inject({ method: "POST", url: `/rides/${trip.id}/passengers/${seat.id}/dropoff`, headers: auth(d.id, "DRIVER"), payload: {} });
    expect(drop.statusCode).toBe(200);
    expect((await reload(trip.id)).status).toBe("COMPLETED");
    await vi.waitFor(async () => {
      expect(await reload(req.id)).toMatchObject({ status: "MATCHED", driverId: d.id, acceptedVia: "next_trip", nextTripDriverId: d.id });
    });
    expect((await reload(req.id)).matchedAt).not.toBeNull();
    await vi.waitFor(() => expect(push.sent.some((p) => p.kind === "DRIVER_ASSIGNED" && p.userIds.includes(req.riderId))).toBe(true));
    expect(await hasQueuedNextTrip(prisma, d.id)).toBe(false);
  });

  it("the current trip cancelled early: the next trip starts straight away", async () => {
    const d = await driver();
    const trip = await currentTrip(d.id, { to: near(), status: "MATCHED" });
    const req = await request();
    await broadcastRide(prisma, req.id);
    await acceptNextTrip(prisma, req.id, d.id);

    const cancel = await app.inject({ method: "POST", url: `/rides/${trip.id}/cancel`, headers: auth(trip.riderId, "RIDER"), payload: {} });
    expect(cancel.statusCode).toBe(200);
    await vi.waitFor(async () => expect(await reload(req.id)).toMatchObject({ status: "MATCHED", driverId: d.id, acceptedVia: "next_trip" }));
  });

  it("the sweep: a missed start happens; a driver gone offline sends it back to search", async () => {
    const { d, trip, req } = await queuedOn();
    await prisma.ride.update({ where: { id: trip.id }, data: { status: "COMPLETED", completedAt: new Date() } });
    await sweepNextTrips(prisma);
    expect(await reload(req.id)).toMatchObject({ status: "MATCHED", driverId: d.id, acceptedVia: "next_trip" });

    // That driver is on the started trip now and would compete for the next request: off the road for this part.
    await prisma.driver.updateMany({ data: { isOnline: false } });
    const second = await queuedOn();
    await prisma.driver.update({ where: { userId: second.d.id }, data: { isOnline: false } });
    await sweepNextTrips(prisma);
    expect(await reload(second.req.id)).toMatchObject({ status: "REQUESTED", nextTripDriverId: null });
  });
});

describe("admin", () => {
  it("Settings → Dispatch: the switch is off by default and saves with an audit row; Live and Rides show queued next trips", async () => {
    const admin = await createTestUser("RIDER");
    await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
    users.push(admin.id);

    await prisma.dispatchSetting.deleteMany({});
    const before = (await app.inject({ method: "GET", url: "/admin/dispatch-settings", headers: auth(admin.id, "ADMIN") })).json();
    expect(before.settings.nextTripEnabled).toBe(false);
    expect(before.defaults.nextTripEnabled).toBe(false);
    expect(before.nextTrips7d).toEqual({ queued: expect.any(Number), started: expect.any(Number) });
    const put = await app.inject({
      method: "PUT",
      url: "/admin/dispatch-settings",
      headers: auth(admin.id, "ADMIN"),
      payload: { searchWindowSeconds: before.settings.searchWindowSeconds, nextTripEnabled: true },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().settings.nextTripEnabled).toBe(true);
    expect(await prisma.adminAuditLog.count({ where: { actor: admin.id, action: "dispatch.next_trip" } })).toBe(1);

    const { d, req } = await queuedOn();
    const live = (await app.inject({ method: "GET", url: "/admin/live", headers: auth(admin.id, "ADMIN") })).json();
    expect(live.nextTrips).toEqual(expect.arrayContaining([expect.objectContaining({ rideId: req.id, driverUserId: d.id })]));
    expect(live.drivers.find((x: { userId: string }) => x.userId === d.id)?.nextTripRideId).toBe(req.id);

    const rides = (await app.inject({ method: "GET", url: `/admin/rides?q=${req.id}`, headers: auth(admin.id, "ADMIN") })).json();
    expect(rides.rides[0]).toMatchObject({ id: req.id, nextTrip: { driverId: d.id }, acceptedVia: null });
  });

  it("Live counts only riders still in the car or waiting: never dropped-off, no-show or cancelled ones", async () => {
    const admin = await createTestUser("RIDER");
    await prisma.user.update({ where: { id: admin.id }, data: { role: "ADMIN" } });
    users.push(admin.id);
    const d = await driver();
    const car = await currentTrip(d.id, { to: NORTH, type: "SHARED", status: "MATCHED" });
    // Four more riders join: Ama (a booking for 2), Bea, Cal, Dee.
    const seat = async (seats = 1) => {
      const r = await rider();
      return prisma.ridePassenger.create({
        data: { rideId: car.id, riderId: r.id, pickupZoneId: zones.pickup.id, dropoffZoneId: zones.adjacent.id, status: "WAITING", lockedFare: 700, seats },
      });
    };
    const first = car.passengers[0]!;
    const [ama, bea, cal] = [await seat(2), await seat(), await seat()];
    await seat(); // Dee, still waiting at the end.
    await prisma.ride.update({ where: { id: car.id }, data: { occupancy: 6 } });
    const step = (p: { id: string }, action: string, payload: object = {}) =>
      app.inject({ method: "POST", url: `/rides/${car.id}/passengers/${p.id}/${action}`, headers: auth(d.id, "DRIVER"), payload });
    const live = async () => {
      clearAdminCache();
      const body = (await app.inject({ method: "GET", url: "/admin/live", headers: auth(admin.id, "ADMIN") })).json();
      return body.trips.find((t: { rideId: string }) => t.rideId === car.id);
    };
    expect(await live()).toMatchObject({ onBoard: 0, toPickUp: 6, riders: 6 });

    // Picked up: the first rider and Ama (2 seats), then the first rider dropped off.
    for (const p of [first, ama]) {
      expect((await step(p, "arrived")).statusCode).toBe(200);
      expect((await step(p, "pickup")).statusCode).toBe(200);
    }
    expect(await live()).toMatchObject({ onBoard: 3, toPickUp: 3 });
    expect((await step(first, "dropoff")).statusCode).toBe(200);
    expect(await live()).toMatchObject({ onBoard: 2, toPickUp: 3, riders: 5 });

    // Bea cancelled by the driver; Cal a no-show (arrived, then the wait ran out).
    expect((await step(bea, "cancel")).statusCode).toBe(200);
    expect((await step(cal, "arrived")).statusCode).toBe(200);
    await applyPassengerTransition(prisma, cal.id, "CANCELLED", new Date(Date.now() + 60 * 60_000), {
      expectedRideId: car.id,
      expectedDriverId: d.id,
      onlyFrom: ["ARRIVED"],
      noShow: true,
      legacyNoShowMinutes: 3,
    });
    expect((await prisma.ridePassenger.findUniqueOrThrow({ where: { id: cal.id } })).noShowAt).not.toBeNull();
    // "2 on board · 1 to pick up": Ama's two seats, and Dee.
    expect(await live()).toMatchObject({ onBoard: 2, toPickUp: 1, riders: 3 });
    expect((await reload(car.id)).occupancy).toBe(3);
  });
});
