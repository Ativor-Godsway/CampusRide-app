/**
 * CampusRide Wrapped. Pins:
 *   1. off: GET /me/wrapped says { enabled: false }; drivers are refused;
 *   2. on: the story counts the rider's own requests (not the row a driver
 *      cancel moved them to, not before the period) and paid seats (Ride
 *      alone's seat is never marked dropped off), with places resolved;
 *   3. nothing about another rider is ever in the answer;
 *   4. the share card and its page work only with the real token, only while on;
 *   5. a rider with no requests has no story; admin changes are checked and logged.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../db/prisma";
import { registerWrappedRoutes } from "./wrapped";
import { signAccessToken } from "../services/auth/tokens";
import { createTestUser, getTestZones } from "../services/ride/testFixtures";
import { clearWrappedSettingCache, setWrappedSetting } from "../services/wrapped/settings";
import { clearWrappedCaches } from "../services/wrapped/story";

let app: FastifyInstance;
const userIds: string[] = [];
const placeIds: string[] = [];

beforeAll(async () => {
  app = Fastify();
  registerWrappedRoutes(app, prisma);
  await app.ready();
});

afterEach(async () => {
  await prisma.wrappedSetting.deleteMany({});
  clearWrappedSettingCache();
  clearWrappedCaches();
  const ids = userIds.splice(0);
  await prisma.adminAuditLog.deleteMany({ where: { actor: { in: ids } } });
  await prisma.driverCancellation.deleteMany({ where: { riderId: { in: ids } } });
  const rides = await prisma.ride.findMany({ where: { riderId: { in: ids } }, select: { id: true } });
  await prisma.ridePassenger.deleteMany({ where: { rideId: { in: rides.map((r) => r.id) } } });
  await prisma.ride.deleteMany({ where: { id: { in: rides.map((r) => r.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.place.deleteMany({ where: { id: { in: placeIds.splice(0) } } });
});

afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function person(role: "RIDER" | "DRIVER" | "ADMIN" = "RIDER", name?: string) {
  const created = await createTestUser(role === "DRIVER" ? "DRIVER" : "RIDER");
  const user = await prisma.user.update({ where: { id: created.id }, data: { role, ...(name ? { name } : {}) } });
  userIds.push(user.id);
  return { user, headers: { authorization: `Bearer ${signAccessToken({ userId: user.id, role })}` } };
}

const IN_PERIOD = new Date("2026-12-01T08:15:00.000Z");

/** A ride `riderId` asked for, to a label pin or a Place, with their seat. */
async function ride(
  riderId: string,
  opts: {
    status?: "COMPLETED" | "CANCELLED";
    type?: "LONE" | "SHARED";
    seat?: "DROPPED_OFF" | "WAITING" | "CANCELLED";
    fare?: number;
    dropoffLabel?: string;
    dropoffPlaceId?: string;
    createdAt?: Date;
  } = {},
) {
  const { pickup, dropoff } = await getTestZones();
  const createdAt = opts.createdAt ?? IN_PERIOD;
  return prisma.ride.create({
    data: {
      riderId,
      type: opts.type ?? "SHARED",
      status: opts.status ?? "COMPLETED",
      pickupZoneId: pickup.id,
      dropoffZoneId: dropoff.id,
      pickupLabel: "Wrapped Test Hall",
      dropoffLabel: opts.dropoffLabel ?? "Wrapped Test Market",
      dropoffPlaceId: opts.dropoffPlaceId ?? null,
      createdAt,
      completedAt: opts.status === "CANCELLED" ? null : new Date(createdAt.getTime() + 15 * 60_000),
      passengers: {
        create: {
          riderId,
          pickupZoneId: pickup.id,
          dropoffZoneId: dropoff.id,
          status: opts.seat ?? "DROPPED_OFF",
          lockedFare: opts.fare ?? 700,
          fareCharged: opts.seat === "DROPPED_OFF" || opts.seat === undefined ? (opts.fare ?? 700) : null,
          tripMeters: 1200,
        },
      },
    },
  });
}

async function turnOn(actor: string) {
  await setWrappedSetting(prisma, actor, { enabled: true, periodEnd: null, title: "Semester 1" });
}

describe("GET /me/wrapped", () => {
  it("is off until an admin turns it on, and is for riders only", async () => {
    const rider = await person();
    const driver = await person("DRIVER");
    const off = await app.inject({ method: "GET", url: "/me/wrapped", headers: rider.headers });
    expect(off.json()).toEqual({ enabled: false });
    expect((await app.inject({ method: "GET", url: "/me/wrapped", headers: driver.headers })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/me/wrapped" })).statusCode).toBe(401);
  });

  it("tells the rider's own story, and nobody else's", async () => {
    const admin = await person("ADMIN");
    const ama = await person("RIDER", "Ama Wrappedtest Mensah");
    const other = await person("RIDER", "Kofi Secretname");
    const { dropoff } = await getTestZones();
    const library = await prisma.place.create({
      data: { name: "Wrapped Test Library", category: "FACULTY", latitude: dropoff.latitude, longitude: dropoff.longitude, zoneId: dropoff.id },
    });
    placeIds.push(library.id);

    // Ride alone, completed: its seat is never marked dropped off.
    await ride(ama.user.id, { type: "LONE", seat: "WAITING", fare: 1500, dropoffPlaceId: library.id });
    await ride(ama.user.id, { fare: 700, dropoffPlaceId: library.id });
    await ride(ama.user.id, { status: "CANCELLED", seat: "CANCELLED" });
    // The row a driver cancel moved Ama to: the same request, not counted twice.
    const moved = await ride(ama.user.id, { status: "CANCELLED", seat: "CANCELLED" });
    await prisma.driverCancellation.create({
      data: { rideId: "r", ridePassengerId: `p-${moved.id}`, driverUserId: admin.user.id, riderId: ama.user.id, rebookedRideId: moved.id },
    });
    // Before the launch: not in the period.
    await ride(ama.user.id, { createdAt: new Date("2026-11-20T10:00:00.000Z") });
    // Someone else's rides, to the same place.
    await ride(other.user.id, { dropoffPlaceId: library.id });

    await turnOn(admin.user.id);
    const res = await app.inject({ method: "GET", url: "/me/wrapped", headers: ama.headers });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.enabled).toBe(true);
    expect(body.title).toBe("Semester 1");
    expect(body.story).toMatchObject({
      firstName: "Ama",
      requests: 3,
      completed: 2,
      spentPesewas: 2200,
      activeDays: 1,
      timeType: "EARLY_BIRD",
      segment: "REGULAR",
      walkingKm: 2.4,
      topPlaces: [
        { name: "Wrapped Test Library", count: 2 },
        { name: "Wrapped Test Market", count: 1 },
      ],
      topRoute: { from: "Wrapped Test Hall", to: "Wrapped Test Library", count: 2 },
    });
    expect(body.story.rank).toBeGreaterThanOrEqual(1);
    expect(body.story.riderNumber).toBeGreaterThanOrEqual(1);
    const text = res.body;
    expect(text).not.toContain("Secretname");
    expect(text).not.toContain("Kofi");
    expect(text).not.toContain(other.user.id);
    expect(text).not.toContain(other.user.phone);
    expect(text).not.toContain("Mensah");

    // The share card and its page.
    const { imageUrl, pageUrl } = body.share as { imageUrl: string; pageUrl: string };
    const card = await app.inject({ method: "GET", url: new URL(imageUrl).pathname });
    expect(card.statusCode).toBe(200);
    expect(card.headers["content-type"]).toBe("image/png");
    expect(card.rawPayload.subarray(1, 4).toString()).toBe("PNG");
    const page = await app.inject({ method: "GET", url: `${new URL(pageUrl).pathname}?fbclid=x` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`<meta property="og:image" content="${imageUrl}">`);
    expect(page.body).toContain("Ama&#39;s CampusRide Wrapped");
    expect(page.body).not.toContain("Mensah");

    // A forged token: the same rider id with a made-up signature.
    const forged = `/w/${ama.user.id}.AAAAAAAAAAAAAAAAAAAAAA`;
    expect((await app.inject({ method: "GET", url: forged })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/wrapped/nonsense/card.png" })).statusCode).toBe(404);

    // Off again: the links stop working.
    await setWrappedSetting(prisma, admin.user.id, { enabled: false, periodEnd: null, title: "Semester 1" });
    expect((await app.inject({ method: "GET", url: new URL(imageUrl).pathname })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/me/wrapped", headers: ama.headers })).json()).toEqual({ enabled: false });
  });

  it("a rider who never asked for a ride has no story and no links", async () => {
    const admin = await person("ADMIN");
    const rider = await person();
    await turnOn(admin.user.id);
    const body = (await app.inject({ method: "GET", url: "/me/wrapped", headers: rider.headers })).json();
    expect(body).toEqual({ enabled: true, title: "Semester 1", story: null, share: null });
  });

  it("a rider who asked but never rode is a Believer", async () => {
    const admin = await person("ADMIN");
    const rider = await person();
    await ride(rider.user.id, { status: "CANCELLED", seat: "CANCELLED" });
    await turnOn(admin.user.id);
    const story = (await app.inject({ method: "GET", url: "/me/wrapped", headers: rider.headers })).json().story;
    expect(story).toMatchObject({ requests: 1, completed: 0, spentPesewas: 0, segment: "BELIEVER", rank: null, riderType: "FOUNDING_RIDER" });
  });
});

describe("admin Settings → Wrapped", () => {
  it("checks the values and logs each change", async () => {
    const admin = await person("ADMIN");
    const rider = await person();
    const put = (payload: Record<string, unknown>, headers = admin.headers) => app.inject({ method: "PUT", url: "/admin/wrapped", headers, payload });

    expect((await put({ enabled: true, periodEnd: null, title: "S1" }, rider.headers)).statusCode).toBe(403);
    const bad = await put({ enabled: true, periodEnd: "2026-11-01T00:00:00.000Z", title: "S1" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/after it starts/);

    const ok = await put({ enabled: true, periodEnd: "2026-12-13T17:20:05.000Z", title: "  Semester 1  " });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings).toMatchObject({ enabled: true, periodEnd: "2026-12-13T17:20:05.000Z", title: "Semester 1", updatedBy: { id: admin.user.id } });
    const log = await prisma.adminAuditLog.findFirst({ where: { actor: admin.user.id, action: "wrapped.settings" } });
    expect(log?.reason).toBe('off, "Semester 1", until now -> on, "Semester 1", until 2026-12-13T17:20:05.000Z');

    const read = await app.inject({ method: "GET", url: "/admin/wrapped", headers: admin.headers });
    expect(read.json().settings.enabled).toBe(true);
  });
});
