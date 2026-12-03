import type { PrismaClient } from "@prisma/client";
import { bonusTierReached } from "@rida/shared";
import { driverBalances } from "../admin/cash";
import { syncRecentBonuses } from "./compute";
import { getBonusSettings } from "./settings";

/**
 * The admin site's daily bonus report (Payouts & commission → Bonus): per
 * driver per Accra day, riders, tier, bonus, fares, commission due and the
 * day's net (commission − bonus: below 0, CampusRide owes the driver that
 * day); the cost per day and per week; and each driver's running balance
 * (all time, as on Cash owed: below 0, CampusRide owes them).
 */

const DAY_MS = 86_400_000;
const dayStart = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** The Monday of an Accra day's week, "YYYY-MM-DD". */
export function weekOf(day: string): string {
  const d = dayStart(day);
  const back = (d.getUTCDay() + 6) % 7;
  return dayOf(new Date(d.getTime() - back * DAY_MS));
}

export async function bonusReport(prisma: PrismaClient, fromDay: string, toDay: string, now: Date = new Date()) {
  await syncRecentBonuses(prisma, now);
  const from = dayStart(fromDay);
  const to = new Date(dayStart(toDay).getTime() + DAY_MS);
  const [settings, rows, commissions] = await Promise.all([
    getBonusSettings(prisma),
    prisma.driverDailyBonus.findMany({
      where: { day: { gte: from, lt: to } },
      orderBy: [{ day: "asc" }, { amountPesewas: "desc" }],
      include: { driver: { select: { name: true, driver: { select: { id: true, plate: true } } } } },
    }),
    prisma.commissionLedger.findMany({
      where: { createdAt: { gte: from, lt: to }, waived: false },
      select: { driverUserId: true, amountPesewas: true, createdAt: true },
    }),
  ]);
  const commissionBy = new Map<string, number>();
  for (const c of commissions) {
    const key = `${c.driverUserId}|${dayOf(c.createdAt)}`;
    commissionBy.set(key, (commissionBy.get(key) ?? 0) + c.amountPesewas);
  }
  const balances = await driverBalances(prisma, [...new Set(rows.map((r) => r.driverUserId))]);

  const perDriverDay = rows.map((r) => {
    const day = dayOf(r.day);
    const commission = commissionBy.get(`${r.driverUserId}|${day}`) ?? 0;
    return {
      day,
      driver: { userId: r.driverUserId, driverId: r.driver.driver?.id ?? null, name: r.driver.name, plate: r.driver.driver?.plate ?? null },
      riders: r.riders,
      countedRiders: r.countedRiders,
      tierRiders: bonusTierReached(r.countedRiders, settings.tiers)?.riders ?? null,
      bonusPesewas: r.amountPesewas,
      faresPesewas: r.faresPesewas,
      commissionPesewas: commission,
      /** commission − bonus for the day: positive, the driver owes it; negative, CampusRide does. */
      netPesewas: commission - r.amountPesewas,
      final: r.finalizedAt !== null,
    };
  });

  const perDay = new Map<string, { day: string; drivers: number; driversPaid: number; riders: number; bonusPesewas: number; faresPesewas: number; commissionPesewas: number }>();
  for (const r of perDriverDay) {
    const d = perDay.get(r.day) ?? { day: r.day, drivers: 0, driversPaid: 0, riders: 0, bonusPesewas: 0, faresPesewas: 0, commissionPesewas: 0 };
    d.drivers += 1;
    if (r.bonusPesewas > 0) d.driversPaid += 1;
    d.riders += r.riders;
    d.bonusPesewas += r.bonusPesewas;
    d.faresPesewas += r.faresPesewas;
    d.commissionPesewas += r.commissionPesewas;
    perDay.set(r.day, d);
  }
  const perWeek = new Map<string, { weekOf: string; days: number; bonusPesewas: number; faresPesewas: number; commissionPesewas: number }>();
  for (const d of perDay.values()) {
    const w = perWeek.get(weekOf(d.day)) ?? { weekOf: weekOf(d.day), days: 0, bonusPesewas: 0, faresPesewas: 0, commissionPesewas: 0 };
    w.days += 1;
    w.bonusPesewas += d.bonusPesewas;
    w.faresPesewas += d.faresPesewas;
    w.commissionPesewas += d.commissionPesewas;
    perWeek.set(w.weekOf, w);
  }
  const drivers = [...new Map(perDriverDay.map((r) => [r.driver.userId, r.driver])).values()].map((d) => {
    const b = balances.get(d.userId);
    return { ...d, balancePesewas: b?.balancePesewas ?? 0, bonusAllTimePesewas: b?.bonusPesewas ?? 0, paidOutPesewas: b?.paidOutPesewas ?? 0 };
  });
  const total = (k: "bonusPesewas" | "faresPesewas" | "commissionPesewas") => perDriverDay.reduce((s, r) => s + r[k], 0);
  return {
    generatedAt: now.toISOString(),
    settings: {
      enabled: settings.enabled,
      tiers: settings.tiers,
      startsOn: settings.startsOn,
      endsOn: settings.endsOn,
      minTripMeters: settings.minTripMeters,
      maxPerRiderPerDay: settings.maxPerRiderPerDay,
      updatedAt: settings.updatedAt?.toISOString() ?? null,
    },
    totals: {
      bonusPesewas: total("bonusPesewas"),
      faresPesewas: total("faresPesewas"),
      commissionPesewas: total("commissionPesewas"),
      /** What CampusRide owes drivers now (all time), and how many. */
      owedToDriversPesewas: drivers.reduce((s, d) => s + Math.max(0, -d.balancePesewas), 0),
      driversOwed: drivers.filter((d) => d.balancePesewas < 0).length,
    },
    perDay: [...perDay.values()],
    perWeek: [...perWeek.values()],
    perDriverDay,
    drivers,
  };
}

/** Totals only, no names (the investor portal and the Finance page). */
export async function bonusTotals(prisma: PrismaClient, fromDay: string, toDay: string, now: Date = new Date()) {
  const r = await bonusReport(prisma, fromDay, toDay, now);
  const all = await driverBalances(prisma);
  let owed = 0;
  let driversOwed = 0;
  for (const b of all.values()) {
    if (b.balancePesewas < 0) {
      owed += -b.balancePesewas;
      driversOwed += 1;
    }
  }
  return {
    generatedAt: r.generatedAt,
    settings: { enabled: r.settings.enabled, startsOn: r.settings.startsOn, endsOn: r.settings.endsOn, tiers: r.settings.tiers },
    bonusPesewas: r.totals.bonusPesewas,
    owedToDriversPesewas: owed,
    driversOwed,
    perDay: r.perDay.map((d) => ({ day: d.day, drivers: d.drivers, driversPaid: d.driversPaid, riders: d.riders, bonusPesewas: d.bonusPesewas })),
    perWeek: r.perWeek.map((w) => ({ weekOf: w.weekOf, days: w.days, bonusPesewas: w.bonusPesewas })),
  };
}
