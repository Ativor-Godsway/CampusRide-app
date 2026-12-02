/**
 * `npm run staging:fake-bonus` — gives a STAGING test driver some completed
 * fake trips today, so the driver app's "December launch bonus" card, the
 * Earnings tab, the balance ("CampusRide owes you") and the admin site's
 * Bonus tab can be tested on the staging apps (STAGING.md).
 *
 *   npm run staging:fake-bonus --workspace apps/server
 *   npm run staging:fake-bonus --workspace apps/server -- --driver 12 --riders 14
 *   npm run staging:fake-bonus --workspace apps/server -- --cleanup
 *
 * --driver 11 (Yaw Staging, default) or 12 (Abena Staging). --riders: how many
 * riders to add (default 13: "13/15 riders: 2 more for GH₵150"); run it again
 * with --riders 2 to watch the next tier unlock. Each trip is a real campus
 * route priced by the distance bands in force on staging (Pricing page), with
 * its commission recorded as on a real trip. The fake riders are the
 * simulator's "+233099… (test)" accounts: --cleanup removes them, their trips
 * and the driver's bonus for today.
 *
 * Turn the bonus on first (admin site, Payouts & commission → Bonus).
 * Staging only: it refuses any other database (requestSim/env.ts).
 */
import { SIM_ON_STAGING } from "../requestSim/env"; // MUST stay first: loads .env.staging (with --staging) and refuses anything else.
import { PrismaClient } from "@prisma/client";
import { bonusDay, formatCedis, isBonusDay } from "@rida/shared";
import { dbHostFromUrl } from "../../db/dbHostGuard";
import { ensureSimRiders, MAX_SIM_RIDERS } from "../sim/simAccounts";
import { cleanupSimulatorData } from "../sim/cleanup";
import { SIM_SPOTS } from "../requestSim/plan";
import { quoteFares } from "../../services/ride/farePricing";
import { commissionFor, getCommissionTerms, isWaivedAt } from "../../services/commission/settings";
import { driverBonusToday } from "../../services/bonus/compute";
import { getBonusSettings } from "../../services/bonus/settings";
import { driverBalance } from "../../services/admin/cash";

const DRIVERS: Record<string, string> = { "11": "+233990000011", "12": "+233990000012" };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  if (!SIM_ON_STAGING) throw new Error("staging:fake-bonus runs on staging only (npm run staging:fake-bonus).");
  const prisma = new PrismaClient({ log: ["error"] });
  try {
    const which = arg("driver") ?? "11";
    const phone = DRIVERS[which];
    if (!phone) throw new Error("--driver must be 11 (Yaw Staging) or 12 (Abena Staging).");
    const driver = await prisma.user.findUnique({ where: { phone }, select: { id: true, name: true, role: true } });
    if (!driver || driver.role !== "DRIVER") throw new Error(`No staging driver ${phone}: run npm run staging:accounts first.`);
    console.log(`\nCampusRide fake bonus trips (STAGING)\n  database: ${dbHostFromUrl(process.env.DATABASE_URL ?? "")}\n  driver:   ${driver.name}`);
    const today = bonusDay(new Date());

    if (process.argv.includes("--cleanup")) {
      const r = await cleanupSimulatorData(prisma);
      const bonus = await prisma.driverDailyBonus.deleteMany({ where: { driverUserId: driver.id, day: new Date(`${today}T00:00:00.000Z`) } });
      console.log(`  Removed ${r.accounts} fake riders, ${r.rides} trips, ${r.ledgerRows} commission rows, and ${bonus.count} bonus row for today.\n`);
      return;
    }

    const count = Math.max(1, Math.min(2 * MAX_SIM_RIDERS, Math.round(Number(arg("riders") ?? 13))));
    const settings = await getBonusSettings(prisma);
    if (!isBonusDay(today, settings)) {
      console.log("  ! The bonus isn't counting today (off, or outside its days). Trips are added anyway; turn it on in admin → Bonus.");
    }
    const places = [];
    for (const spot of SIM_SPOTS) {
      const p = await prisma.place.findFirst({
        where: { isActive: true, OR: spot.patterns.map((pattern) => ({ name: { contains: pattern, mode: "insensitive" as const } })) },
        select: { id: true, name: true, latitude: true, longitude: true, zoneId: true },
        orderBy: { name: "asc" },
      });
      if (p) places.push(p);
    }
    if (places.length < 2) throw new Error("Fewer than two campus places found on staging.");
    const riders = await ensureSimRiders(prisma, Math.min(count, MAX_SIM_RIDERS));
    const terms = await getCommissionTerms(prisma);
    const start = Date.now() - count * 60_000;
    for (let i = 0; i < count; i++) {
      const from = places[i % places.length]!;
      const to = places[(i + 1 + Math.floor(i / places.length)) % places.length]!;
      const a = from.id === to.id ? places[(i + 2) % places.length]! : to;
      const pickup = { placeId: from.id, latitude: from.latitude, longitude: from.longitude };
      const dropoff = { placeId: a.id, latitude: a.latitude, longitude: a.longitude };
      const quote = await quoteFares(prisma, pickup, dropoff);
      const fare = quote.sharedBySeats[0];
      const rider = riders[i % riders.length]!;
      const at = new Date(start + i * 60_000);
      const ride = await prisma.ride.create({
        data: {
          riderId: rider.id,
          driverId: driver.id,
          type: "SHARED",
          status: "COMPLETED",
          source: "APP",
          paymentMethod: "CASH",
          occupancy: 1,
          pickupZoneId: from.zoneId,
          dropoffZoneId: a.zoneId,
          pickupLat: from.latitude,
          pickupLng: from.longitude,
          pickupPlaceId: from.id,
          pickupLabel: from.name,
          dropoffLat: a.latitude,
          dropoffLng: a.longitude,
          dropoffPlaceId: a.id,
          dropoffLabel: a.name,
          pickupNote: "fake bonus trip (test)",
          matchedAt: new Date(at.getTime() - 10 * 60_000),
          departedAt: new Date(at.getTime() - 6 * 60_000),
          completedAt: at,
          passengers: {
            create: {
              riderId: rider.id,
              pickupZoneId: from.zoneId,
              dropoffZoneId: a.zoneId,
              status: "DROPPED_OFF",
              seats: 1,
              lockedFare: fare,
              fareCharged: fare,
              tripMeters: quote.distanceMeters,
              pickupLat: from.latitude,
              pickupLng: from.longitude,
              pickupPlaceId: from.id,
              dropoffLat: a.latitude,
              dropoffLng: a.longitude,
              dropoffPlaceId: a.id,
              pickedUpAt: new Date(at.getTime() - 6 * 60_000),
              droppedOffAt: at,
            },
          },
        },
      });
      await prisma.commissionLedger.create({
        data: { driverUserId: driver.id, rideId: ride.id, amountPesewas: commissionFor(fare, terms.rateBps), rateBps: terms.rateBps, waived: isWaivedAt(terms, at) },
      });
      const km = quote.distanceMeters === null ? "?" : (quote.distanceMeters / 1000).toFixed(2);
      console.log(`  ✓ ${rider.name.padEnd(14)} ${from.name} → ${a.name}  ${km} km  ${formatCedis(fare)}`);
    }
    const card = await driverBonusToday(prisma, driver.id);
    const balance = await driverBalance(prisma, driver.id);
    console.log(
      `\n  Today: ${card.riders} riders, ${card.countedRiders} counted, bonus ${formatCedis(card.bonusPesewas)}, fares ${formatCedis(card.faresPesewas)}.` +
        `\n  Balance: ${balance.balancePesewas >= 0 ? `driver owes ${formatCedis(balance.balancePesewas)}` : `CampusRide owes ${formatCedis(-balance.balancePesewas)}`}.` +
        `\n  Clean up: npm run staging:fake-bonus --workspace apps/server -- --cleanup\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(`\n✗ ${(err as Error).message}\n`);
  process.exitCode = 1;
});
