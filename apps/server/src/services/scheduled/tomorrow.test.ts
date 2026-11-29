/**
 * Scheduled rides for tomorrow (2026-11-29): booking today or tomorrow only,
 * by each day's service hours (Accra days, midnight boundary); tomorrow's
 * cars wait for their day before drivers are offered them, but show on the
 * driver's Schedule tab for planning; the 30-minute pickup heads-up is sent
 * once (claimed in the database), never after a cancel, never when booked
 * too late; and the cancel rule (unchanged) works the same for tomorrow.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Zone } from "@prisma/client";

vi.mock("../ride/dispatch", async (original) => ({
  ...(await original<typeof import("../ride/dispatch")>()),
  broadcastRide: vi.fn(async () => []),
  reofferToDriver: vi.fn(),
}));
// Pushes are recorded, not sent.
vi.mock("./notify", async (original) => ({
  ...(await original<typeof import("./notify")>()),
  schedulePush: vi.fn(),
}));

import { prisma } from "../../db/prisma";
import { createTestDriver, createTestUser, getThreeTestZones } from "../ride/testFixtures";
import { setScheduleSettingsForTests } from "./settings";
import { bookScheduledSeat, cancelScheduledBooking } from "./booking";
import { acceptScheduledCar, driverCancelScheduledCar, evaluateCarNow } from "./dispatch";
import { driverSchedule, riderUpcomingBooking, scheduleOptionsFor } from "./views";
import { scheduledTomorrow } from "./admin";
import { schedulePush } from "./notify";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
// Far in the future (not the other scheduled tests' days); 4 days per test.
const BASE_DAY = Date.UTC(2032, 2, 1);
let block = 0;

let zones: { pickup: Zone; adjacent: Zone; distant: Zone };
const userIds: string[] = [];

/** Today (`d0`), tomorrow (`d1`) and the day after (`d2`) for one test. */
function days() {
  const start = BASE_DAY + block++ * 4 * DAY;
  const on = (day: number) => (h: number, m = 0) => new Date(start + day * DAY + (h * 60 + m) * MIN);
  return { d0: on(0), d1: on(1), d2: on(2) };
}

async function rider() {
  const u = await createTestUser("RIDER");
  userIds.push(u.id);
  return u;
}

async function driver() {
  const { user } = await createTestDriver({ isOnline: true, isApproved: true, currentZoneId: zones.pickup.id });
  userIds.push(user.id);
  return user;
}

const pin = (z: Zone) => ({ latitude: z.latitude, longitude: z.longitude });

function book(riderId: string, arriveBy: Date, now: Date, seats = 1) {
  return bookScheduledSeat(prisma, { riderId, arriveBy, pickup: pin(zones.pickup), dropoff: pin(zones.adjacent), seats }, now);
}

const car = (id: string) => prisma.scheduledCar.findUniqueOrThrow({ where: { id }, include: { bookings: true } });

/** The 30-minute heads-ups sent so far, as [booking id, body]. */
function headsUps(): Array<[string, string]> {
  return vi
    .mocked(schedulePush)
    .mock.calls.map(([, push]) => push)
    .filter((p) => p.dedupeKey.startsWith("schedule-pickup-remind:"))
    .map((p) => [p.id, p.body]);
}

beforeAll(async () => {
  zones = await getThreeTestZones();
});

beforeEach(() => {
  setScheduleSettingsForTests();
  vi.mocked(schedulePush).mockClear();
});

afterAll(async () => {
  const rides = await prisma.ride.findMany({ where: { OR: [{ riderId: { in: userIds } }, { driverId: { in: userIds } }] }, select: { id: true } });
  await prisma.scheduledBooking.deleteMany({ where: { riderId: { in: userIds } } });
  await prisma.scheduledCar.deleteMany({ where: { arriveBy: { gte: new Date(BASE_DAY), lt: new Date(BASE_DAY + 200 * DAY) } } });
  await prisma.scheduleStrike.deleteMany({ where: { riderId: { in: userIds } } });
  await prisma.ride.deleteMany({ where: { id: { in: rides.map((r) => r.id) } } });
  await prisma.driver.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("booking for tomorrow", () => {
  it("inside tomorrow's service hours: booked; outside: refused (the server checks, not just the app)", async () => {
    const { d0, d1 } = days();
    const ok = await book((await rider()).id, d1(10), d0(18));
    expect(ok).toMatchObject({ status: "BOOKED", lockedFare: 700 });
    await expect(book((await rider()).id, d1(7, 30), d0(18))).rejects.toMatchObject({ code: "SLOT_CLOSED", message: expect.stringMatching(/isn't open/) });
    await expect(book((await rider()).id, d1(17, 30), d0(18))).rejects.toMatchObject({ code: "SLOT_CLOSED" });
  });

  it("the day after tomorrow is refused", async () => {
    const { d0, d2 } = days();
    await expect(book((await rider()).id, d2(10), d0(12))).rejects.toMatchObject({
      code: "SLOT_CLOSED",
      status: 422,
      message: "You can schedule a ride for today or tomorrow.",
    });
  });

  it("the day boundary is midnight Accra time", async () => {
    const { d1, d2 } = days();
    const lastSecond = new Date(d1(0).getTime() - 1000);
    // 23:59:59: d1 is tomorrow (bookable), d2 is too far.
    await expect(book((await rider()).id, d1(9), lastSecond)).resolves.toMatchObject({ status: "BOOKED" });
    await expect(book((await rider()).id, d2(9), lastSecond)).rejects.toMatchObject({ code: "SLOT_CLOSED" });
    // 00:00: d2 is now tomorrow.
    await expect(book((await rider()).id, d2(9), d1(0))).resolves.toMatchObject({ status: "BOOKED" });
  });

  it("prices and seats stay as they are (GH₵7 / 14 / 18), locked on the booking", async () => {
    const { d0, d1 } = days();
    const fares = [];
    for (const seats of [1, 2, 3]) fares.push((await book((await rider()).id, d1(9, seats * 10), d0(18), seats)).lockedFare);
    expect(fares).toEqual([700, 1400, 1800]);
  });

  it("the schedule screen gets tomorrow's times, the pickup lead and the cancel rule's numbers", async () => {
    const { d0, d1 } = days();
    const r = await rider();
    const options = await scheduleOptionsFor(
      prisma,
      { riderId: r.id, candidate: { pickup: { zoneId: zones.pickup.id, ...pin(zones.pickup) }, dropoff: { zoneId: zones.adjacent.id, ...pin(zones.adjacent) }, seats: 1 }, sharedBySeats: [700, 1400, 1800], farTrip: false },
      d0(18),
    );
    expect(options.days.map((d) => d.day)).toEqual(["today", "tomorrow"]);
    const tomorrow = options.days[1]!;
    expect(tomorrow.closedText).toBeNull();
    expect(tomorrow.slots).toHaveLength(55);
    expect(tomorrow.slots[0]!.arriveBy).toBe(d1(8).toISOString());
    expect(tomorrow.slots.every((s) => s.bookable)).toBe(true);
    expect(options.days[0]!.slots.some((s) => s.bookable)).toBe(false);
    expect(options.pickupLeadMinutes).toBeGreaterThanOrEqual(9);
    expect(options.settings).toMatchObject({ freeCancelMinutes: 30, strikesToBlock: 2, blockDays: 7 });
  });
});

describe("tomorrow's cars and drivers", () => {
  it("a full car for tomorrow isn't offered until that day, but drivers see it under Tomorrow for planning", async () => {
    const { d0, d1 } = days();
    const d = await driver();
    const b = await book((await rider()).id, d1(10), d0(18), 3);
    expect((await car(b.carId)).offeredAt).toBeNull();

    const tab = await driverSchedule(prisma, d.id, d0(20));
    expect(tab.open.find((c) => c.carId === b.carId)).toBeUndefined();
    const planned = tab.tomorrow.find((c) => c.carId === b.carId)!;
    expect(planned).toMatchObject({ seats: 3, canAccept: false, mine: false, note: "For planning. Opens to drivers tomorrow.", riders: [] });
    await expect(acceptScheduledCar(prisma, d.id, b.carId, "SCHEDULE", d0(20))).rejects.toMatchObject({ code: "NOT_OFFERED" });

    // Midnight: it's that day now, and today's rules apply (3 seats: offered at once).
    await evaluateCarNow(prisma, b.carId, d0(23, 59));
    expect((await car(b.carId)).offeredAt).toBeNull();
    await evaluateCarNow(prisma, b.carId, d1(0));
    expect((await car(b.carId)).offeredAt).not.toBeNull();
    const morning = await driverSchedule(prisma, d.id, d1(7));
    expect(morning.open.find((c) => c.carId === b.carId)).toMatchObject({ canAccept: true });
    expect(morning.tomorrow.find((c) => c.carId === b.carId)).toBeUndefined();
    await expect(acceptScheduledCar(prisma, d.id, b.carId, "SCHEDULE", d1(7))).resolves.toMatchObject({ status: "ACCEPTED" });
  });

  it("admin Overview: tomorrow's count and cars by pickup time and zone (names only for the admin)", async () => {
    const { d0, d1 } = days();
    const [a, b] = [await rider(), await rider()];
    await book(a.id, d1(11), d0(9), 2);
    await book(b.id, d1(9), d0(9));
    const admin = await scheduledTomorrow(prisma, { riderNames: true }, d0(9));
    const mineRows = admin.rows.filter((r) => r.arriveBy === d1(11).toISOString() || r.arriveBy === d1(9).toISOString());
    expect(mineRows.map((r) => r.arriveBy)).toEqual([d1(9).toISOString(), d1(11).toISOString()]);
    expect(mineRows[1]).toMatchObject({ seats: 2, bookings: 1, pickupZone: zones.pickup.name, dropoffZone: zones.adjacent.name, accepted: false });
    expect(Date.parse(mineRows[0]!.pickupAround)).toBeLessThan(d1(9).getTime());
    expect(mineRows[0]!.riderFirstNames).toHaveLength(1);
    expect(admin.bookings).toBeGreaterThanOrEqual(2);
    expect(admin.seats).toBeGreaterThanOrEqual(3);
    const investor = await scheduledTomorrow(prisma, { riderNames: false }, d0(9));
    expect(investor.rows.every((r) => !("riderFirstNames" in r))).toBe(true);
  });
});

describe("the 30-minute pickup heads-up", () => {
  it("is sent once, 30 minutes before the estimated pickup, even with no driver yet, and survives a restart", async () => {
    const { d0, d1 } = days();
    const r = await rider();
    const b = await book(r.id, d1(10), d0(18));
    const view = await riderUpcomingBooking(prisma, r.id, d0(18));
    const pickup = Date.parse(view!.pickupAround!);
    expect(pickup).toBeLessThan(d1(10).getTime());

    await evaluateCarNow(prisma, b.carId, new Date(pickup - 31 * MIN));
    expect(headsUps()).toEqual([]);
    await evaluateCarNow(prisma, b.carId, new Date(pickup - 30 * MIN));
    const clock = new Date(pickup).toISOString().slice(11, 16);
    const [h, m] = clock.split(":").map(Number) as [number, number];
    expect(headsUps()).toEqual([[b.id, `Your CampusRide is coming at ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}. Be ready at your pickup 👍`]]);
    // Nothing in memory decides it: a fresh evaluation (as after a restart or deploy) doesn't send it again.
    await evaluateCarNow(prisma, b.carId, new Date(pickup - 29 * MIN));
    await evaluateCarNow(prisma, b.carId, new Date(pickup - 25 * MIN));
    expect(headsUps()).toHaveLength(1);
    expect((await prisma.scheduledBooking.findUniqueOrThrow({ where: { id: b.id } })).pickupRemindedAt).not.toBeNull();
  });

  it("is not sent after the rider cancelled", async () => {
    const { d0, d1 } = days();
    const r = await rider();
    const b = await book(r.id, d1(10), d0(18));
    const pickup = Date.parse((await riderUpcomingBooking(prisma, r.id, d0(18)))!.pickupAround!);
    await cancelScheduledBooking(prisma, r.id, b.id, d0(20));
    await evaluateCarNow(prisma, b.carId, new Date(pickup - 30 * MIN));
    expect(headsUps()).toEqual([]);
  });

  it("is not sent when booked less than 30 minutes before pickup", async () => {
    const { d1 } = days();
    const d = await driver();
    const first = await book((await rider()).id, d1(10), d1(6), 3);
    const accepted = await acceptScheduledCar(prisma, d.id, first.carId, "POPUP", d1(6, 5));
    // A late join, 20 minutes before the driver leaves.
    const lateAt = new Date(accepted.leaveBy!.getTime() - 20 * MIN);
    const late = await book((await rider()).id, d1(10), lateAt);
    expect(late.carId).toBe(first.carId);
    const leaveBy = (await car(first.carId)).leaveBy!;
    await evaluateCarNow(prisma, first.carId, new Date(leaveBy.getTime() - 10 * MIN));
    // The rider who booked early gets it; the late one never does.
    expect(headsUps().map(([id]) => id)).toEqual([first.id]);
    expect((await prisma.scheduledBooking.findUniqueOrThrow({ where: { id: late.id } })).pickupRemindedAt).toBeNull();
  });

  it("with a driver: goes on the driver's leave-by, and a driver giving the car back doesn't send it again", async () => {
    const { d0, d1 } = days();
    const d = await driver();
    const b = await book((await rider()).id, d1(10), d0(18), 3);
    await evaluateCarNow(prisma, b.carId, d1(0));
    const accepted = await acceptScheduledCar(prisma, d.id, b.carId, "SCHEDULE", d1(7));
    const leaveBy = accepted.leaveBy!.getTime();
    await evaluateCarNow(prisma, b.carId, new Date(leaveBy - 30 * MIN));
    expect(headsUps().map(([id]) => id)).toEqual([b.id]);
    await driverCancelScheduledCar(prisma, d.id, b.carId, new Date(leaveBy - 28 * MIN));
    await evaluateCarNow(prisma, b.carId, new Date(leaveBy - 27 * MIN));
    expect(headsUps()).toHaveLength(1);
  });
});

describe("cancelling a tomorrow booking (the rule is unchanged)", () => {
  it("free until 30 minutes before the arrive-by time; later is a strike", async () => {
    const { d0, d1 } = days();
    const [a, b] = [await rider(), await rider()];
    const free = await book(a.id, d1(10), d0(18));
    const late = await book(b.id, d1(10), d0(18));
    const view = await riderUpcomingBooking(prisma, a.id, d0(18));
    expect(view!.freeCancelUntil).toBe(d1(9, 30).toISOString());
    expect(await cancelScheduledBooking(prisma, a.id, free.id, d1(9, 30))).toMatchObject({ strike: false });
    expect(await cancelScheduledBooking(prisma, b.id, late.id, d1(9, 31))).toMatchObject({ strike: true });
  });
});
