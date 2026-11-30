/**
 * Take-back (2026-11-30): a driver who gave a scheduled car back may take it
 * again from the Schedule tab while no other driver has taken it and pickup
 * hasn't started; every give-back and take-back is in the log. And the
 * reason a rider gives for cancelling a scheduled ride is saved (the
 * free / strike rule is unchanged) and counted for the admin.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Zone } from "@prisma/client";

vi.mock("../ride/dispatch", async (original) => ({
  ...(await original<typeof import("../ride/dispatch")>()),
  broadcastRide: vi.fn(async () => []),
  reofferToDriver: vi.fn(),
}));
vi.mock("./notify", async (original) => ({ ...(await original<typeof import("./notify")>()), schedulePush: vi.fn() }));

import { prisma } from "../../db/prisma";
import { createTestDriver, createTestUser, getThreeTestZones } from "../ride/testFixtures";
import { setScheduleSettingsForTests } from "./settings";
import { bookScheduledSeat, cancelScheduledBooking } from "./booking";
import { acceptScheduledCar, driverCancelScheduledCar, evaluateCarNow } from "./dispatch";
import { driverSchedule } from "./views";
import { scheduledDayForAdmin } from "./admin";
import { scheduledCancels } from "../../routes/adminInsights";
import { scheduledCarDetail, scheduledCarsForDay } from "./adminDetail";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const BASE_DAY = Date.UTC(2033, 4, 2);
let dayIndex = 0;
let zones: { pickup: Zone; adjacent: Zone; distant: Zone };
const userIds: string[] = [];

function newDay() {
  const day = BASE_DAY + dayIndex++ * DAY;
  return (h: number, m = 0) => new Date(day + (h * 60 + m) * MIN);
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
const book = (riderId: string, arriveBy: Date, now: Date, seats = 1) =>
  bookScheduledSeat(prisma, { riderId, arriveBy, pickup: pin(zones.pickup), dropoff: pin(zones.adjacent), seats }, now);
const car = (id: string) => prisma.scheduledCar.findUniqueOrThrow({ where: { id } });
const log = async (carId: string) =>
  (await prisma.scheduledRideEvent.findMany({ where: { carId, kind: { in: ["ACCEPTED", "DRIVER_CANCELLED", "TAKEN_BACK"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((e) => [e.kind, e.detail]);

beforeAll(async () => {
  zones = await getThreeTestZones();
});

beforeEach(() => setScheduleSettingsForTests());

afterAll(async () => {
  const cars = await prisma.scheduledCar.findMany({ where: { arriveBy: { gte: new Date(BASE_DAY), lt: new Date(BASE_DAY + 100 * DAY) } }, select: { id: true } });
  await prisma.scheduledRideEvent.deleteMany({ where: { carId: { in: cars.map((c) => c.id) } } });
  const rides = await prisma.ride.findMany({ where: { OR: [{ riderId: { in: userIds } }, { driverId: { in: userIds } }] }, select: { id: true } });
  await prisma.scheduledBooking.deleteMany({ where: { riderId: { in: userIds } } });
  await prisma.scheduledCar.deleteMany({ where: { id: { in: cars.map((c) => c.id) } } });
  await prisma.scheduleStrike.deleteMany({ where: { riderId: { in: userIds } } });
  await prisma.ride.deleteMany({ where: { id: { in: rides.map((r) => r.id) } } });
  await prisma.driver.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("take-back", () => {
  it("a driver who gave a car back can take it again from the Schedule tab; both are logged", async () => {
    const at = newDay();
    const a = await driver();
    const b = await book((await rider()).id, at(10), at(6), 3);
    await acceptScheduledCar(prisma, a.id, b.carId, "POPUP", at(6, 5));
    await driverCancelScheduledCar(prisma, a.id, b.carId, at(7));
    expect(await car(b.carId)).toMatchObject({ status: "OPEN", driverId: null });

    const tab = await driverSchedule(prisma, a.id, at(7, 1));
    expect(tab.open.find((c) => c.carId === b.carId)).toMatchObject({ takeBack: true, canAccept: true, mine: false });

    await expect(acceptScheduledCar(prisma, a.id, b.carId, "SCHEDULE", at(7, 2))).resolves.toMatchObject({ status: "ACCEPTED", driverId: a.id });
    expect(await log(b.carId)).toEqual([
      ["ACCEPTED", "POPUP"],
      ["DRIVER_CANCELLED", a.id],
      ["TAKEN_BACK", a.id],
    ]);
    // Taken back, it's theirs again: no "take back" on it any more.
    const after = await driverSchedule(prisma, a.id, at(7, 3));
    expect(after.mine.find((c) => c.carId === b.carId)).toMatchObject({ mine: true });
    expect(after.open.find((c) => c.carId === b.carId)).toBeUndefined();
    // The admin's day view counts both.
    const day = await scheduledDayForAdmin(prisma, at(0).toISOString().slice(0, 10), at(7, 3));
    const row = day.slots.flatMap((s) => s.cars).find((c) => c.id === b.carId)!;
    expect(row).toMatchObject({ givenBack: 1, takenBack: 1 });
  });

  it("works even when the car isn't on offer right now (other drivers can't accept it then)", async () => {
    const at = newDay();
    const [a, other] = [await driver(), await driver()];
    const b = await book((await rider()).id, at(12), at(6), 2);
    await evaluateCarNow(prisma, b.carId, at(11, 30)); // 2 seats: offered 30 minutes before
    await acceptScheduledCar(prisma, a.id, b.carId, "POPUP", at(11, 31));
    // Offers for 2 seats now open later, so the given-back car isn't re-offered at once.
    setScheduleSettingsForTests({ offerLaterMinutes: 10, noDriverMinutes: 5, soloLiveMinutes: 5, bookingCutoffMinutes: 5 });
    await driverCancelScheduledCar(prisma, a.id, b.carId, at(11, 32));
    expect((await car(b.carId)).offeredAt).toBeNull();
    await expect(acceptScheduledCar(prisma, other.id, b.carId, "SCHEDULE", at(11, 33))).rejects.toMatchObject({ code: "NOT_OFFERED" });
    await expect(acceptScheduledCar(prisma, a.id, b.carId, "SCHEDULE", at(11, 33))).resolves.toMatchObject({ driverId: a.id });
  });

  it("not once another driver has taken it", async () => {
    const at = newDay();
    const [a, other] = [await driver(), await driver()];
    const b = await book((await rider()).id, at(10), at(6), 3);
    await acceptScheduledCar(prisma, a.id, b.carId, "POPUP", at(6, 5));
    await driverCancelScheduledCar(prisma, a.id, b.carId, at(7));
    await acceptScheduledCar(prisma, other.id, b.carId, "SCHEDULE", at(7, 1));
    expect((await driverSchedule(prisma, a.id, at(7, 2))).open.find((c) => c.carId === b.carId)).toBeUndefined();
    await expect(acceptScheduledCar(prisma, a.id, b.carId, "SCHEDULE", at(7, 2))).rejects.toMatchObject({ code: "SCHEDULE_TAKEN" });
    // The other driver gives it back too: now it's theirs to take back, not the first driver's.
    await driverCancelScheduledCar(prisma, other.id, b.carId, at(7, 3));
    expect((await driverSchedule(prisma, a.id, at(7, 4))).open.find((c) => c.carId === b.carId)?.takeBack).toBeFalsy();
    expect((await driverSchedule(prisma, other.id, at(7, 4))).open.find((c) => c.carId === b.carId)).toMatchObject({ takeBack: true });
  });

  it("not once pickup has started: the car went to live requests", async () => {
    const at = newDay();
    const a = await driver();
    const b = await book((await rider()).id, at(12), at(6), 2);
    await evaluateCarNow(prisma, b.carId, at(11, 30));
    await acceptScheduledCar(prisma, a.id, b.carId, "POPUP", at(11, 31));
    await driverCancelScheduledCar(prisma, a.id, b.carId, at(11, 34));
    // 25 minutes before with no driver: its riders become live requests.
    await evaluateCarNow(prisma, b.carId, at(11, 35));
    expect((await car(b.carId)).status).toBe("LIVE");
    expect((await driverSchedule(prisma, a.id, at(11, 36))).open.find((c) => c.carId === b.carId)).toBeUndefined();
    await expect(acceptScheduledCar(prisma, a.id, b.carId, "SCHEDULE", at(11, 36))).rejects.toMatchObject({ code: "SCHEDULE_TAKEN" });
  });
});

describe("cancel reasons", () => {
  it("the reason (and a note with Other) is saved; free / strike is unchanged; the admin counts them", async () => {
    const at = newDay();
    const [r1, r2, r3] = [await rider(), await rider(), await rider()];
    const b1 = await book(r1.id, at(10), at(6));
    const b2 = await book(r2.id, at(11), at(6));
    const b3 = await book(r3.id, at(12), at(6));
    expect(await cancelScheduledBooking(prisma, r1.id, b1.id, at(7), { reason: "CLASS_TIME_CHANGED", note: null })).toMatchObject({ strike: false });
    expect(await cancelScheduledBooking(prisma, r2.id, b2.id, at(10, 45), { reason: "OTHER", note: "Lecturer moved the quiz" })).toMatchObject({ strike: true });
    // An older build sends no reason.
    await cancelScheduledBooking(prisma, r3.id, b3.id, at(8));

    const rows = await prisma.scheduledBooking.findMany({ where: { id: { in: [b1.id, b2.id, b3.id] } }, orderBy: { arriveBy: "asc" } });
    expect(rows.map((r) => [r.cancelReason, r.cancelNote, r.lateCancel])).toEqual([
      ["CLASS_TIME_CHANGED", null, false],
      ["OTHER", "Lecturer moved the quiz", true],
      [null, null, false],
    ]);

    // The period is when they cancelled (the test clock), which is when cancelledAt was set.
    const counts = await scheduledCancels(prisma, { from: at(0), to: at(24) });
    expect(counts).toMatchObject({ cancellations: 3, free: 2, late: 1 });
    expect(counts.reasons.map((r) => [r.label, r.count]).sort()).toEqual(
      [
        ["Class time changed", 1],
        ["Not given", 1],
        ["Other", 1],
      ].sort(),
    );
  });
});

describe("the admin Scheduled page", () => {
  it("each car with its riders (who shares with whom), statuses, driver and timeline; nothing personal without people", async () => {
    const at = newDay();
    const d = await driver();
    const [r1, r2, r3] = [await rider(), await rider(), await rider()];
    const a = await book(r1.id, at(10), at(6), 2);
    await book(r2.id, at(10), at(6, 1));
    const gone = await book(r3.id, at(10), at(6, 2));
    expect(gone.carId).toBe(a.carId);
    await cancelScheduledBooking(prisma, r3.id, gone.id, at(7), { reason: "CLASS_TIME_CHANGED", note: "Moved to 2 pm" });
    await acceptScheduledCar(prisma, d.id, a.carId, "POPUP", at(7, 5));
    await driverCancelScheduledCar(prisma, d.id, a.carId, at(7, 10));
    await acceptScheduledCar(prisma, d.id, a.carId, "SCHEDULE", at(7, 15));

    const cars = await scheduledCarsForDay(prisma, at(0), { people: true });
    const car = cars.find((c) => c.id === a.carId)!;
    expect(car).toMatchObject({ status: "ACCEPTED", statusLabel: "Driver accepted", seats: 3, pricePesewas: 2100, givenBack: 1, takenBack: 1 });
    expect(car.driver).toMatchObject({ id: d.id, phone: expect.stringMatching(/^\+233/) });
    expect(car.pickupAround && Date.parse(car.pickupAround)).toBeLessThan(at(10).getTime());
    expect(car.bookings).toHaveLength(3);
    const byRider = new Map(car.bookings.map((b) => [b.rider!.id, b]));
    expect(byRider.get(r1.id)).toMatchObject({ seats: 2, pricePesewas: 1400, status: "ACCEPTED", bookedAt: at(6).toISOString(), rider: { phone: expect.stringMatching(/^\+233/) } });
    expect(byRider.get(r3.id)).toMatchObject({ status: "CANCELLED", statusLabel: "Cancelled · Class time changed", cancelReason: "Class time changed", cancelNote: "Moved to 2 pm" });
    // The cancelled rider comes last.
    expect(car.bookings[2]!.rider!.id).toBe(r3.id);

    const detail = (await scheduledCarDetail(prisma, a.carId, { people: true }))!;
    const what = detail.timeline.map((t) => t.what);
    expect(what.some((w) => /booked \(2 seat\(s\)\), a new car$/.test(w))).toBe(true);
    expect(what.some((w) => /cancelled: Class time changed \(free\)$/.test(w))).toBe(true);
    expect(what.filter((w) => / accepted from the pop-up$/.test(w))).toHaveLength(1);
    expect(what.filter((w) => / gave the car back$/.test(w))).toHaveLength(1);
    expect(what.filter((w) => / took the car back$/.test(w))).toHaveLength(1);

    // Without people (the investor): no rider or driver objects, no note; "Rider 1".
    const anon = (await scheduledCarsForDay(prisma, at(0), { people: false })).find((c) => c.id === a.carId)!;
    expect("driver" in anon).toBe(false);
    expect(anon.bookings.every((b) => !("rider" in b) && !("cancelNote" in b) && !("liveDriver" in b))).toBe(true);
    expect(anon.bookings.map((b) => b.riderLabel)).toEqual(["Rider 1", "Rider 2", "Rider 3"]);
    const anonDetail = JSON.stringify(await scheduledCarDetail(prisma, a.carId, { people: false }));
    for (const id of [d.id, r1.id, r2.id, r3.id]) expect(anonDetail.includes(id)).toBe(false);
    expect(anonDetail).toContain("The driver gave the car back");
  });
});
