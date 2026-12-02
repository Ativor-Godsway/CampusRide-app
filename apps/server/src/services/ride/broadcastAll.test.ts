/**
 * Free drivers get a request all at the same time (services/ride/dispatch.ts
 * broadcastRide): one broadcast to every live free driver who can take it,
 * a push to each, and the first to accept wins; the others' pop-ups close
 * (ride:offer_closed) and their accept is refused. Never one driver at a time.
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
import { signAccessToken } from "../auth/tokens";
import { createTestDriver, createTestUser, getThreeTestZones } from "./testFixtures";
import { broadcastRide } from "./dispatch";
import { requestsForDriver } from "./requestFit";
import { registerDriverRoutes } from "../../routes/driver";

let zones: { pickup: Zone; adjacent: Zone; distant: Zone };
const users: string[] = [];
let app: FastifyInstance;

const auth = (id: string) => ({ authorization: `Bearer ${signAccessToken({ userId: id, role: "DRIVER" })}` });
const reload = (id: string) => prisma.ride.findUniqueOrThrow({ where: { id } });

async function freeDriver() {
  const { user } = await createTestDriver({ isOnline: true, isApproved: true, currentZoneId: zones.pickup.id });
  await prisma.driver.update({ where: { userId: user.id }, data: { lastLat: zones.pickup.latitude, lastLng: zones.pickup.longitude } });
  users.push(user.id);
  return user;
}

async function request(type: "LONE" | "SHARED") {
  const r = await createTestUser("RIDER");
  users.push(r.id);
  return prisma.ride.create({
    data: {
      riderId: r.id,
      type,
      status: "REQUESTED",
      broadcastStartedAt: new Date(),
      pickupZoneId: zones.pickup.id,
      dropoffZoneId: zones.adjacent.id,
      pickupLat: zones.pickup.latitude,
      pickupLng: zones.pickup.longitude,
      dropoffLat: zones.adjacent.latitude,
      dropoffLng: zones.adjacent.longitude,
      passengers: {
        create: {
          riderId: r.id,
          pickupZoneId: zones.pickup.id,
          dropoffZoneId: zones.adjacent.id,
          status: "WAITING",
          lockedFare: 700,
          pickupLat: zones.pickup.latitude,
          pickupLng: zones.pickup.longitude,
          dropoffLat: zones.adjacent.latitude,
          dropoffLng: zones.adjacent.longitude,
        },
      },
    },
  });
}

beforeAll(async () => {
  zones = await getThreeTestZones();
  app = Fastify();
  registerDriverRoutes(app, prisma);
  await app.ready();
});

beforeEach(async () => {
  push.sent = [];
  // Only this test's drivers are on the road.
  await prisma.driver.updateMany({ data: { isOnline: false } });
});

afterAll(async () => {
  await prisma.ride.deleteMany({ where: { OR: [{ riderId: { in: users } }, { driverId: { in: users } }] } });
  await prisma.driver.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await app.close();
});

describe("several free drivers", () => {
  it.each(["LONE", "SHARED"] as const)("%s: all of them receive the request at once, in one broadcast, with a push each", async (type) => {
    const [a, b, c] = [await freeDriver(), await freeDriver(), await freeDriver()];
    const req = await request(type);
    const broadcasts = vi.spyOn(rideSocket, "emitDriverBroadcast").mockImplementation(() => {});
    try {
      const offered = await broadcastRide(prisma, req.id);
      expect(offered.map((d) => d.userId).sort()).toEqual([a.id, b.id, c.id].sort());
      // One emit, to all three: nobody waits behind anybody.
      const toReq = broadcasts.mock.calls.filter(([, p]) => p.rideId === req.id);
      expect(toReq).toHaveLength(1);
      expect([...toReq[0]![0]].sort()).toEqual([a.id, b.id, c.id].sort());
      await vi.waitFor(() =>
        expect(push.sent.filter((p) => p.kind === "RIDE_REQUEST").flatMap((p) => p.userIds).sort()).toEqual([a.id, b.id, c.id].sort()),
      );
      for (const id of [a.id, b.id, c.id]) expect((await requestsForDriver(prisma, id)).map((r) => r.id)).toContain(req.id);
      await vi.waitFor(async () => expect(await prisma.rideOffer.count({ where: { rideId: req.id } })).toBe(3));
    } finally {
      broadcasts.mockRestore();
    }
  });

  it("first to accept wins; the others' pop-ups close and their accept is refused", async () => {
    const [a, b, c] = [await freeDriver(), await freeDriver(), await freeDriver()];
    const req = await request("LONE");
    await broadcastRide(prisma, req.id);

    const closed = vi.spyOn(rideSocket, "emitOfferClosed").mockImplementation(() => {});
    try {
      const first = await app.inject({ method: "POST", url: `/rides/${req.id}/claim`, headers: auth(b.id), payload: {} });
      expect(first.statusCode).toBe(200);
      expect(await reload(req.id)).toMatchObject({ status: "MATCHED", driverId: b.id });

      await vi.waitFor(() => {
        const to = closed.mock.calls.filter(([, p]) => p.rideId === req.id && p.reason === "TAKEN").flatMap(([ids]) => ids);
        expect(to).toEqual(expect.arrayContaining([a.id, c.id]));
      });
      for (const loser of [a, c]) {
        const late = await app.inject({ method: "POST", url: `/rides/${req.id}/claim`, headers: auth(loser.id), payload: {} });
        expect(late.statusCode).toBe(409);
        expect((await requestsForDriver(prisma, loser.id)).map((r) => r.id)).not.toContain(req.id);
      }
      expect((await reload(req.id)).driverId).toBe(b.id);
    } finally {
      closed.mockRestore();
    }
  });

  it("accepts at the same instant: exactly one wins", async () => {
    const drivers = [await freeDriver(), await freeDriver(), await freeDriver()];
    const req = await request("LONE");
    await broadcastRide(prisma, req.id);
    const results = await Promise.all(
      drivers.map((d) => app.inject({ method: "POST", url: `/rides/${req.id}/claim`, headers: auth(d.id), payload: {} })),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(2);
  });
});
