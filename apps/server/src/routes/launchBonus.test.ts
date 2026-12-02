/**
 * The December launch bonus (2026-12-03). Pins:
 *   1. tiers are totals by counted riders a day: 9 → 0, 10 → GH₵100,
 *      15 → GH₵150, 20 → GH₵200, 30+ → GH₵250 (the most);
 *   2. riders = paid seats dropped off (a 2-seat booking is 2, Ride alone 1);
 *      cancelled and no-show bookings never count; under 0.7 km by road
 *      doesn't count; the same rider counts at most twice per driver per day;
 *   3. days are Accra days: the count starts again at midnight, and a day is
 *      frozen once it's over (a later tier change doesn't alter it);
 *   4. it stops after the last day; extending it makes days count again;
 *   5. money: commission stays on fares only; the bonus is credited against
 *      it; a bigger bonus means CampusRide owes the driver, shown to the
 *      driver and paid out by an admin (never more than owed);
 *   6. admin report per driver per day; investors see totals only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { User } from "@prisma/client";
import { DEFAULT_LAUNCH_BONUS, bonusDay } from "@rida/shared";
import { prisma } from "../db/prisma";
import { registerAllRoutes } from "./index";
import { DummyOtpService } from "../services/otp/DummyOtpService";
import { DummyPaymentService } from "../services/payment/DummyPaymentService";
import { signAccessToken } from "../services/auth/tokens";
import { getTestZones } from "../services/ride/testFixtures";
import { uniqueGhanaPhone } from "../test/testPhone";
import { clearAdminCache } from "../services/admin/cache";
import { driverBalance, reconciles } from "../services/admin/cash";
import { clearCommissionTermsCache } from "../services/commission/settings";
import { clearBonusSettingsCache } from "../services/bonus/settings";
import { syncBonusDay } from "../services/bonus/compute";
import type { PaystackClient } from "../services/commission/paystack";

const paystack: PaystackClient = {
  configured: false,
  chargeMomo: async () => {
    throw new Error("not used");
  },
  submitOtp: async () => ({ kind: "refused", message: "no" }),
  initializeCheckout: async () => ({ kind: "failed", message: "no" }) as never,
  verify: async () => ({ kind: "not_found" }),
};

let app: FastifyInstance;
const userIds: string[] = [];
const rideIds: string[] = [];
let admin: User;
let zones: { pickup: { id: string }; dropoff: { id: string } };

const DAY = 86_400_000;
const today = () => bonusDay(new Date());
const dayOffset = (n: number) => bonusDay(new Date(Date.now() + n * DAY));
const auth = (u: User) => ({ authorization: `Bearer ${signAccessToken({ userId: u.id, role: u.role })}` });
const get = (url: string, as: User) => app.inject({ method: "GET", url, headers: auth(as) });
const post = (url: string, payload: object, as: User) => app.inject({ method: "POST", url, headers: auth(as), payload });
const put = (url: string, payload: object, as: User) => app.inject({ method: "PUT", url, headers: auth(as), payload });

async function user(role: "RIDER" | "DRIVER" | "ADMIN", name: string) {
  const u = await prisma.user.create({ data: { phone: uniqueGhanaPhone(), name, role } });
  userIds.push(u.id);
  return u;
}

async function driver(name: string) {
  const u = await user("DRIVER", name);
  await prisma.driver.create({ data: { userId: u.id, carMake: "Toyota", carModel: "Vitz", carColor: "Green", plate: `GT ${Math.floor(Math.random() * 9000) + 1000}-30`, isApproved: true } });
  return u;
}

interface TripOpts {
  rider?: User;
  seats?: number;
  meters?: number | null;
  at?: Date;
  status?: "DROPPED_OFF" | "CANCELLED" | "NO_SHOW";
  fare?: number;
}

/** A Shared booking the driver dropped off (or that was cancelled / a no-show). */
async function sharedTrip(d: User, o: TripOpts = {}) {
  const rider = o.rider ?? (await user("RIDER", "Ama Rider"));
  const at = o.at ?? new Date(Date.now() - 60_000);
  // A no-show is a CANCELLED seat with noShowAt.
  const status = o.status === "NO_SHOW" ? "CANCELLED" : (o.status ?? "DROPPED_OFF");
  const ride = await prisma.ride.create({
    data: {
      riderId: rider.id,
      driverId: d.id,
      pickupZoneId: zones.pickup.id,
      dropoffZoneId: zones.dropoff.id,
      type: "SHARED",
      status: "COMPLETED",
      completedAt: at,
      passengers: {
        create: [
          {
            riderId: rider.id,
            pickupZoneId: zones.pickup.id,
            dropoffZoneId: zones.dropoff.id,
            status,
            seats: o.seats ?? 1,
            tripMeters: o.meters === undefined ? 1500 : o.meters,
            lockedFare: o.fare ?? 900,
            fareCharged: status === "DROPPED_OFF" ? (o.fare ?? 900) : null,
            pickedUpAt: status === "DROPPED_OFF" ? at : null,
            noShowAt: o.status === "NO_SHOW" ? at : null,
            droppedOffAt: status === "DROPPED_OFF" ? at : null,
          },
        ],
      },
    } as never,
  });
  rideIds.push(ride.id);
  return ride;
}

/** A completed Ride alone (1 rider, however many people). */
async function loneTrip(d: User, o: TripOpts = {}) {
  const rider = o.rider ?? (await user("RIDER", "Kofi Rider"));
  const at = o.at ?? new Date(Date.now() - 60_000);
  const ride = await prisma.ride.create({
    data: {
      riderId: rider.id,
      driverId: d.id,
      pickupZoneId: zones.pickup.id,
      dropoffZoneId: zones.dropoff.id,
      type: "LONE",
      status: "COMPLETED",
      completedAt: at,
      passengers: { create: [{ riderId: rider.id, pickupZoneId: zones.pickup.id, dropoffZoneId: zones.dropoff.id, status: "WAITING", seats: 3, tripMeters: 2000, lockedFare: 1500 }] },
    } as never,
  });
  rideIds.push(ride.id);
  return ride;
}

async function many(d: User, n: number) {
  for (let i = 0; i < n; i++) await sharedTrip(d);
}

const settingsBody = (changes: object = {}) => ({
  enabled: true,
  tiers: DEFAULT_LAUNCH_BONUS.tiers,
  startsOn: dayOffset(-2),
  endsOn: dayOffset(6),
  minTripMeters: 700,
  maxPerRiderPerDay: 2,
  ...changes,
});
const setBonus = async (changes: object = {}) => {
  const res = await put("/admin/bonus/settings", settingsBody(changes), admin);
  expect(res.statusCode).toBe(200);
  return res.json();
};
const card = async (d: User) => (await get("/driver/bonus", d)).json();

beforeAll(async () => {
  app = Fastify();
  registerAllRoutes(app, prisma, { otpService: new DummyOtpService(), paymentService: new DummyPaymentService(), paystack });
  await app.ready();
  zones = await getTestZones();
  admin = await user("ADMIN", "Bonus Admin");
});

beforeEach(async () => {
  clearAdminCache();
  clearCommissionTermsCache();
  clearBonusSettingsCache();
  await prisma.commissionSetting.deleteMany({});
  await setBonus();
});

afterEach(async () => {
  await prisma.driverDailyBonus.deleteMany({ where: { driverUserId: { in: userIds } } });
});

afterAll(async () => {
  await prisma.driverBonusSetting.update({
    where: { id: "launch" },
    data: { enabled: false, startsOn: null, endsOn: new Date("2026-12-09T00:00:00Z"), tiers: DEFAULT_LAUNCH_BONUS.tiers as never, minTripMeters: 700, maxPerRiderPerDay: 2 },
  });
  clearBonusSettingsCache();
  await prisma.driverDailyBonus.deleteMany({ where: { driverUserId: { in: userIds } } });
  await prisma.driverCashPayment.deleteMany({ where: { driverUserId: { in: userIds }, reversesId: { not: null } } });
  await prisma.driverCashPayment.deleteMany({ where: { driverUserId: { in: userIds } } });
  await prisma.commissionLedger.deleteMany({ where: { driverUserId: { in: userIds } } });
  await prisma.ridePassenger.deleteMany({ where: { rideId: { in: rideIds } } });
  await prisma.ride.deleteMany({ where: { id: { in: rideIds } } });
  await prisma.adminAuditLog.deleteMany({ where: { actor: { in: userIds } } });
  await prisma.driver.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
});

describe("tiers (totals, not added)", () => {
  it("9 → nothing, 10 → GH₵100, 15 → GH₵150, 20 → GH₵200, 30 and more → GH₵250", async () => {
    const d = await driver("Tier Driver");
    await many(d, 9);
    expect(await card(d)).toMatchObject({ active: true, day: today(), riders: 9, countedRiders: 9, bonusPesewas: 0, endsOn: dayOffset(6) });
    await many(d, 1);
    expect((await card(d)).bonusPesewas).toBe(10_000);
    await many(d, 5);
    expect((await card(d)).bonusPesewas).toBe(15_000);
    await many(d, 5);
    expect((await card(d)).bonusPesewas).toBe(20_000);
    await many(d, 10);
    expect(await card(d)).toMatchObject({ riders: 30, bonusPesewas: 25_000 });
    await many(d, 5);
    expect(await card(d)).toMatchObject({ riders: 35, bonusPesewas: 25_000, faresPesewas: 35 * 900 });
  });
});

describe("which riders count", () => {
  it("counts paid seats; not cancelled or no-show; not under 0.7 km; the same rider at most twice", async () => {
    const d = await driver("Rules Driver");
    const regular = await user("RIDER", "Esi Regular");
    const base = Date.now() - 30 * 60_000;
    await sharedTrip(d, { rider: regular, at: new Date(base) });
    await sharedTrip(d, { rider: regular, at: new Date(base + 60_000), seats: 2 });
    await sharedTrip(d, { rider: regular, at: new Date(base + 120_000) }); // her third: not counted
    await sharedTrip(d, { meters: 699 }); // too short
    await sharedTrip(d, { meters: 700 }); // just long enough
    await sharedTrip(d, { status: "CANCELLED" });
    await sharedTrip(d, { status: "NO_SHOW" });
    await loneTrip(d); // Ride alone: 1 rider, even with 3 people
    const c = await card(d);
    // Riders: 1 + 2 + 1 + 1 + 1 + 1 = 7 paid seats; counted: 1 + 2 + 1 (700 m) + 1 (Ride alone) = 5.
    expect(c).toMatchObject({ riders: 7, countedRiders: 5, bonusPesewas: 0 });
  });
});

describe("days", () => {
  it("starts again at midnight Accra, and freezes a day once it is over", async () => {
    const d = await driver("Midnight Driver");
    const midnight = Date.parse(`${today()}T00:00:00.000Z`);
    for (let i = 0; i < 10; i++) await sharedTrip(d, { at: new Date(midnight - 5 * 60_000 + i) }); // yesterday 23:55
    for (let i = 0; i < 3; i++) await sharedTrip(d, { at: new Date(midnight + 5 * 60_000 + i) }); // today 00:05
    const now = new Date(midnight + 10 * 60_000);
    await syncBonusDay(prisma, dayOffset(-1), { now });
    await syncBonusDay(prisma, today(), { now });
    const rows = await prisma.driverDailyBonus.findMany({ where: { driverUserId: d.id }, orderBy: { day: "asc" } });
    expect(rows.map((r) => [r.day.toISOString().slice(0, 10), r.riders, r.amountPesewas, r.finalizedAt !== null])).toEqual([
      [dayOffset(-1), 10, 10_000, true],
      [today(), 3, 0, false],
    ]);
    // A later tier change doesn't touch a day already over.
    await setBonus({ tiers: [{ riders: 5, pesewas: 5_000 }, { riders: 10, pesewas: 50_000 }] });
    await syncBonusDay(prisma, dayOffset(-1), { now: new Date() });
    expect((await prisma.driverDailyBonus.findUniqueOrThrow({ where: { id: rows[0]!.id } })).amountPesewas).toBe(10_000);
  });

  it("stops after the last day; extending it makes the days count again (drivers see the new date)", async () => {
    const d = await driver("End Driver");
    await many(d, 10);
    await setBonus({ startsOn: dayOffset(-5), endsOn: dayOffset(-1) });
    expect(await card(d)).toMatchObject({ active: false, bonusPesewas: 0 });
    expect(await syncBonusDay(prisma, today())).toBe(0);
    expect(await prisma.driverDailyBonus.count({ where: { driverUserId: d.id } })).toBe(0);
    await setBonus({ startsOn: dayOffset(-5), endsOn: dayOffset(3) });
    expect(await card(d)).toMatchObject({ active: true, bonusPesewas: 10_000, endsOn: dayOffset(3) });
    const audit = await prisma.adminAuditLog.findFirstOrThrow({ where: { actor: admin.id, action: "bonus.update" }, orderBy: { timestamp: "desc" } });
    expect(audit.reason).toContain(`last day ${dayOffset(-1)} → ${dayOffset(3)}`);
  });

  it("turned off: no card and nothing counts; turned on with no first day: today is the first day", async () => {
    const d = await driver("Off Driver");
    await many(d, 10);
    await setBonus({ enabled: false });
    expect((await card(d)).active).toBe(false);
    await prisma.driverBonusSetting.update({ where: { id: "launch" }, data: { startsOn: null } });
    clearBonusSettingsCache();
    const { startsOn: _drop, ...noStart } = settingsBody();
    const res = await put("/admin/bonus/settings", noStart, admin);
    expect(res.json()).toMatchObject({ enabled: true, startsOn: today() });
  });
});

describe("money: credited against commission", () => {
  it("commission stays on fares; a bigger bonus means CampusRide owes the driver, paid out by an admin", async () => {
    const d = await driver("Money Driver");
    // 10 trips at GH₵9: commission (15% of fares only) GH₵13.50; bonus GH₵100.
    await many(d, 10);
    for (const id of rideIds.slice(-10)) {
      await prisma.commissionLedger.create({ data: { driverUserId: d.id, rideId: id, amountPesewas: 135, rateBps: 1500 } });
    }
    expect((await card(d)).bonusPesewas).toBe(10_000);
    const b = await driverBalance(prisma, d.id);
    expect(b).toMatchObject({ owedPesewas: 1350, bonusPesewas: 10_000, balancePesewas: 1350 - 10_000 });
    expect(reconciles(b)).toBe(true);

    const bal = (await get("/driver/balance", d)).json();
    expect(bal).toMatchObject({ balancePesewas: -8650, owedToDriverPesewas: 8650, bonusPesewas: 10_000, quote: null });

    const too = await post("/admin/cash/payouts", { driverId: d.id, amountPesewas: 8651, method: "MOMO" }, admin);
    expect(too.statusCode).toBe(400);
    const paid = await post("/admin/cash/payouts", { driverId: d.id, amountPesewas: 8650, method: "MOMO", note: "Bonus payout" }, admin);
    expect(paid.statusCode).toBe(201);
    const after = await driverBalance(prisma, d.id);
    expect(after).toMatchObject({ balancePesewas: 0, paidOutPesewas: 8650 });
    expect(reconciles(after)).toBe(true);
    expect((await post("/admin/cash/payouts", { driverId: d.id, amountPesewas: 100, method: "MOMO" }, admin)).statusCode).toBe(409);
    // The commission rows are untouched by the bonus.
    expect((await prisma.commissionLedger.aggregate({ where: { driverUserId: d.id }, _sum: { amountPesewas: true } }))._sum.amountPesewas).toBe(1350);

    // Commission waived: what CampusRide owes still shows; what the driver owes doesn't.
    await put("/admin/commission-terms", { rateBps: 1500, waived: true, waivedFromDay: dayOffset(-30) }, admin);
    await many(d, 1);
    const waived = (await get("/driver/balance", d)).json();
    expect(waived.balancePesewas).toBeLessThanOrEqual(0);

    // A payout can be reversed like any credit.
    const reverse = await post(`/admin/cash/payments/${paid.json().payout.id}/reverse`, { reason: "Sent to the wrong number" }, admin);
    expect(reverse.statusCode).toBe(201);
    expect((await driverBalance(prisma, d.id)).paidOutPesewas).toBe(0);
  });
});

describe("reports", () => {
  it("admin: per driver per day with tier, fares, commission and net; investors: totals only", async () => {
    const d = await driver("Report Driver");
    await many(d, 15);
    const from = `${today()}T00:00:00.000Z`;
    const to = new Date(Date.parse(from) + DAY).toISOString();
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const report = (await get(`/admin/bonus?${q}`, admin)).json();
    const row = report.perDriverDay.find((r: { driver: { userId: string } }) => r.driver.userId === d.id);
    expect(row).toMatchObject({ day: today(), riders: 15, countedRiders: 15, tierRiders: 15, bonusPesewas: 15_000, faresPesewas: 15 * 900, final: false });
    expect(row.netPesewas).toBe(row.commissionPesewas - 15_000);
    expect(report.perDay.find((x: { day: string }) => x.day === today()).bonusPesewas).toBeGreaterThanOrEqual(15_000);
    expect(report.perWeek.length).toBeGreaterThanOrEqual(1);

    const investor = await get(`/investor/bonus?${q}`, admin);
    expect(investor.statusCode).toBe(200);
    expect(investor.body).not.toContain("Report Driver");
    expect(investor.json().bonusPesewas).toBeGreaterThanOrEqual(15_000);

    const finance = (await get(`/finance/summary?${q}`, admin)).json();
    expect(finance.drivers.bonusPesewas).toBeGreaterThanOrEqual(15_000);

    const rider = await user("RIDER", "Nosy Rider");
    expect((await get(`/admin/bonus?${q}`, rider)).statusCode).toBe(403);
    expect((await get("/driver/bonus", rider)).statusCode).toBe(403);
  });
});
