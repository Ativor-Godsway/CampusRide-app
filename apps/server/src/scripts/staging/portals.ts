/**
 * `npm run staging:portals --workspace apps/server` — puts the finance and
 * investor portals' test data on the STAGING database (STAGING.md):
 *
 * - a FINANCE user "Bill Staging" (+233 99 000 0031) and an INVESTOR user
 *   "Isaac Staging" (+233 99 000 0041). Their passwords live ONLY in the
 *   gitignored apps/server/.env.staging (STAGING_FINANCE_PASSWORD,
 *   STAGING_INVESTOR_PASSWORD): made at random the first time, never printed.
 *   This repository is public, so they are never written anywhere else;
 * - sample finance entries (opening balances, an investor payment, a
 *   transfer, spending — and one with a balance that doesn't match), each
 *   with a placeholder receipt and screenshot, if staging has none yet
 *   (entries are locked, so they are added once);
 * - a week of ride request history for the investor's requests feed, using
 *   the staging riders and drivers (completed, cancelled by the rider or the
 *   driver, no driver found), if it isn't there yet.
 *
 * Run `npm run staging:accounts` first (the riders and drivers).
 */
import "./env"; // MUST stay first: loads .env.staging and refuses anything but the staging branch.
import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient, type FinanceFilePurpose } from "@prisma/client";
import { STAGING_TEST_PHONE } from "../../lib/stagingMode";
import { hashPassword } from "../../services/auth/password";
import { createEntry, type EntryAuthor } from "../../services/finance/entries";
import { STAGING_ENV_FILE } from "./env";
import { STAGING_ACCOUNTS } from "./accounts";
import { placeholderPdf, placeholderPng } from "./placeholders";

export const PORTAL_ACCOUNTS = [
  { phone: "+233990000031", typed: "99 000 0031", name: "Bill Staging", role: "FINANCE" as const, envName: "STAGING_FINANCE_PASSWORD" },
  { phone: "+233990000041", typed: "99 000 0041", name: "Isaac Staging", role: "INVESTOR" as const, envName: "STAGING_INVESTOR_PASSWORD" },
];

const HISTORY_MARK = "staging-history";

/** The password in .env.staging, made and saved there the first time. Never printed. */
function passwordFor(envName: string): string {
  const existing = process.env[envName];
  if (existing && existing.length >= 10) return existing;
  const made = randomBytes(12).toString("base64url");
  fs.appendFileSync(STAGING_ENV_FILE, `\n${envName}=${made}\n`);
  process.env[envName] = made;
  console.log(`  saved a new ${envName} in apps/server/.env.staging`);
  return made;
}

async function file(prisma: PrismaClient, uploadedById: string, purpose: FinanceFilePurpose, name: string, pdf = false): Promise<string> {
  const data = pdf ? placeholderPdf(`CampusRide staging sample: ${name}`) : placeholderPng(80 + Math.floor(Math.random() * 120));
  const row = await prisma.financeFile.create({
    data: { purpose, fileName: pdf ? `${name}.pdf` : `${name}.png`, mimeType: pdf ? "application/pdf" : "image/png", sizeBytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), data, uploadedById },
  });
  return row.id;
}

async function seedFinance(prisma: PrismaClient, bill: { id: string; name: string }, admin: { id: string; name: string } | null): Promise<void> {
  if ((await prisma.financeEntry.count()) > 0) {
    console.log("  finance: staging already has entries (they are locked), leaving them");
    return;
  }
  const main = await prisma.financeAccount.findUnique({ where: { id: "fin-main" } });
  const float = await prisma.financeAccount.findUnique({ where: { id: "fin-float" } });
  if (!main || !float) throw new Error("The two finance accounts are missing: run the migrations on staging first.");
  const billAuthor: EntryAuthor = { id: bill.id, kind: "portal", name: bill.name };
  const ownerAuthor: EntryAuthor = admin ? { id: admin.id, kind: "admin", name: admin.name } : billAuthor;
  const day = (n: number, hour = 10) => new Date(Date.now() - n * 86_400_000 + (hour - new Date().getUTCHours()) * 3_600_000).toISOString();
  const shot = (who: EntryAuthor, n: string) => file(prisma, who.id, "BALANCE_SCREENSHOT", n);
  const receipt = (who: EntryAuthor, n: string, pdf = false) => file(prisma, who.id, "RECEIPT", n, pdf);

  await createEntry(prisma, ownerAuthor, { type: "OPENING", accountId: main.id, amountPesewas: 2_000_000, occurredAt: day(6, 9), balances: [{ accountId: main.id, balancePesewas: 2_000_000, screenshotFileId: await shot(ownerAuthor, "main-opening") }] });
  await createEntry(prisma, billAuthor, { type: "OPENING", accountId: float.id, amountPesewas: 50_000, occurredAt: day(6, 9), balances: [{ accountId: float.id, balancePesewas: 50_000, screenshotFileId: await shot(billAuthor, "float-opening") }] });
  await createEntry(prisma, ownerAuthor, {
    type: "IN", accountId: main.id, amountPesewas: 1_000_000, occurredAt: day(5, 11), category: "INVESTMENT", description: "Second investment tranche", counterparty: "Isaac (investor)", method: "BANK",
    receiptFileIds: [await receipt(ownerAuthor, "bank-credit-advice", true)], balances: [{ accountId: main.id, balancePesewas: 3_000_000, screenshotFileId: await shot(ownerAuthor, "main-after-investment") }],
  });
  await createEntry(prisma, billAuthor, {
    type: "TRANSFER", accountId: main.id, toAccountId: float.id, amountPesewas: 500_000, occurredAt: day(4, 12), description: "Float for driver top-ups and marketing", counterparty: "Operations float", method: "BANK",
    receiptFileIds: [await receipt(billAuthor, "transfer-slip")],
    balances: [
      { accountId: main.id, balancePesewas: 2_500_000, screenshotFileId: await shot(billAuthor, "main-after-transfer") },
      { accountId: float.id, balancePesewas: 550_000, screenshotFileId: await shot(billAuthor, "float-after-transfer") },
    ],
  });
  await createEntry(prisma, billAuthor, {
    type: "OUT", accountId: float.id, amountPesewas: 20_000, occurredAt: day(3, 15), category: "DRIVER_TOP_UPS", description: "Weekend top-up", counterparty: "Driver 1", method: "MOMO",
    receiptFileIds: [await receipt(billAuthor, "momo-top-up")], balances: [{ accountId: float.id, balancePesewas: 530_000, screenshotFileId: await shot(billAuthor, "float-after-top-up") }],
  });
  await createEntry(prisma, billAuthor, {
    type: "OUT", accountId: float.id, amountPesewas: 35_000, occurredAt: day(2, 13), category: "MARKETING", description: "Flyers for the halls", counterparty: "Legon print shop", method: "CASH",
    receiptFileIds: [await receipt(billAuthor, "print-receipt")], balances: [{ accountId: float.id, balancePesewas: 495_000, screenshotFileId: await shot(billAuthor, "float-after-flyers") }],
  });
  // The mismatch: GH₵100 out, but the balance typed is GH₵4,800 where the books say GH₵4,850 (a typo: GH₵50 "missing").
  await createEntry(prisma, billAuthor, {
    type: "OUT", accountId: float.id, amountPesewas: 10_000, occurredAt: day(1, 16), category: "TRANSPORT", description: "Taxi to the registrar", counterparty: "Taxi", method: "CASH",
    receiptFileIds: [await receipt(billAuthor, "taxi-receipt")], balances: [{ accountId: float.id, balancePesewas: 480_000, screenshotFileId: await shot(billAuthor, "float-after-taxi") }],
  });
  await createEntry(prisma, billAuthor, {
    type: "OUT", accountId: float.id, amountPesewas: 12_000, occurredAt: day(0, 9), category: "SERVERS_APPS", description: "Server bill", counterparty: "Render", method: "MOMO",
    receiptFileIds: [await receipt(billAuthor, "render-invoice", true)], balances: [{ accountId: float.id, balancePesewas: 473_000, screenshotFileId: await shot(billAuthor, "float-after-servers") }],
  });
  console.log("  finance: 8 sample entries; #7 (taxi) is flagged GH₵50 missing on the Operations float");
}

async function seedHistory(prisma: PrismaClient): Promise<void> {
  if ((await prisma.ride.count({ where: { pickupNote: HISTORY_MARK } })) > 0) {
    console.log("  requests: history already there");
    return;
  }
  const riders = await prisma.user.findMany({ where: { phone: { in: STAGING_ACCOUNTS.filter((a) => a.role === "RIDER").map((a) => a.phone) } } });
  const drivers = await prisma.user.findMany({ where: { phone: { in: STAGING_ACCOUNTS.filter((a) => a.role === "DRIVER").map((a) => a.phone) } } });
  if (!riders.length || !drivers.length) {
    console.log("  requests: no staging riders or drivers yet; run npm run staging:accounts first");
    return;
  }
  const places = await prisma.place.findMany({ where: { isActive: true }, select: { name: true, zoneId: true }, take: 12, orderBy: { name: "asc" } });
  if (places.length < 2) {
    console.log("  requests: staging has no places; run npm run staging:seed first");
    return;
  }
  const outcomes = ["COMPLETED", "COMPLETED", "COMPLETED", "RIDER", "NO_DRIVER", "COMPLETED", "DRIVER", "COMPLETED"] as const;
  let made = 0;
  for (let d = 6; d >= 0; d--) {
    for (let i = 0; i < 6; i++) {
      const outcome = outcomes[(d * 6 + i) % outcomes.length]!;
      const rider = riders[(d + i) % riders.length]!;
      const driver = drivers[(d + i) % drivers.length]!;
      const from = places[(d * 3 + i) % places.length]!;
      const to = places[(d * 3 + i + 5) % places.length]!;
      const at = new Date(Date.now() - d * 86_400_000 - (10 - i) * 45 * 60_000);
      const min = (m: number) => new Date(at.getTime() + m * 60_000);
      const type = i % 3 === 0 ? "LONE" : "SHARED";
      const fare = type === "LONE" ? 1500 : 700;
      const completed = outcome === "COMPLETED";
      await prisma.ride.create({
        data: {
          riderId: rider.id,
          driverId: outcome === "NO_DRIVER" || outcome === "RIDER" ? null : driver.id,
          type,
          status: completed ? "COMPLETED" : "CANCELLED",
          cancelReason: completed ? null : outcome === "RIDER" ? "RIDER_CANCELLED" : outcome === "DRIVER" ? "DRIVER_BACKED_OUT" : "NO_DRIVERS_AVAILABLE",
          pickupZoneId: from.zoneId,
          dropoffZoneId: to.zoneId,
          pickupLabel: from.name,
          dropoffLabel: to.name,
          pickupNote: HISTORY_MARK,
          createdAt: at,
          matchedAt: completed || outcome === "DRIVER" ? min(1) : null,
          completedAt: completed ? min(18) : null,
          cancelledAt: completed ? null : min(outcome === "NO_DRIVER" ? 3 : 4),
          noDriverFoundAt: outcome === "NO_DRIVER" ? min(3) : null,
          passengers: {
            create: [
              {
                riderId: rider.id,
                pickupZoneId: from.zoneId,
                dropoffZoneId: to.zoneId,
                pickupLabel: from.name,
                dropoffLabel: to.name,
                status: completed ? "DROPPED_OFF" : "CANCELLED",
                lockedFare: fare,
                fareCharged: completed ? fare : null,
                arrivedAt: completed ? min(6) : null,
                pickedUpAt: completed ? min(8) : null,
                droppedOffAt: completed ? min(18) : null,
                createdAt: at,
              },
            ],
          },
        },
      });
      made += 1;
    }
  }
  console.log(`  requests: ${made} past requests over the last 7 days`);
}

async function main(): Promise<void> {
  const prisma = new PrismaClient({ log: ["error"] });
  try {
    const admin = await prisma.user.findUnique({ where: { phone: "+233990000021" }, select: { id: true, name: true } });
    let bill: { id: string; name: string } | null = null;
    for (const a of PORTAL_ACCOUNTS) {
      if (!STAGING_TEST_PHONE.test(a.phone)) throw new Error(`${a.phone} is not a staging test number`);
      const passwordHash = await hashPassword(passwordFor(a.envName));
      const user = await prisma.portalUser.upsert({
        where: { phone: a.phone },
        update: { name: a.name, role: a.role, passwordHash, passwordSetAt: new Date(), disabledAt: null },
        create: { phone: a.phone, name: a.name, role: a.role, passwordHash, passwordSetAt: new Date(), createdBy: admin?.id ?? "staging-seed" },
      });
      if (a.role === "FINANCE") bill = { id: user.id, name: user.name };
      console.log(`  ${a.role.padEnd(8)}  ${a.name.padEnd(14)}  ${a.phone}  (type ${a.typed}; password: ${a.envName} in .env.staging)`);
    }
    await seedFinance(prisma, bill!, admin);
    await seedHistory(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
