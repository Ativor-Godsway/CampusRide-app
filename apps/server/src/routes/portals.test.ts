/**
 * Finance and investor portals end to end: portal sign-in (passwords,
 * rate limit, idle end, password reset and turning off), the finance books
 * (opening balances, money in and out, transfers, the auto-check and its
 * flags, corrections, locking, files), the alert texts, and the activity log.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { User } from "@prisma/client";
import { prisma } from "../db/prisma";
import { registerAllRoutes } from "./index";
import { DummyOtpService } from "../services/otp/DummyOtpService";
import { DummyPaymentService } from "../services/payment/DummyPaymentService";
import { signAccessToken } from "../services/auth/tokens";
import { uniqueGhanaPhone } from "../test/testPhone";
import { alertText } from "../services/finance/alerts";
import type { EntryView } from "../services/finance/entries";
import { hashPassword, verifyPassword } from "../services/auth/password";

let app: FastifyInstance;
let admin: User;
const userIds: string[] = [];
const portalIds: string[] = [];
const accountIds: string[] = [];
const alerts: EntryView[] = [];
const PASSWORD = "correct horse battery";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake png body")]).toString("base64");
const PDF = Buffer.from("%PDF-1.4\n% receipt\n").toString("base64");

const adminAuth = () => ({ authorization: `Bearer ${signAccessToken({ userId: admin.id, role: "ADMIN" })}` });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function createPortalUser(role: "FINANCE" | "INVESTOR", name: string) {
  const phone = uniqueGhanaPhone();
  const res = await app.inject({ method: "POST", url: "/admin/portal-users", headers: adminAuth(), payload: { name, phone, role, password: PASSWORD } });
  expect(res.statusCode).toBe(201);
  const user = res.json().user as { id: string; phone: string };
  portalIds.push(user.id);
  return user;
}

async function signIn(phone: string, password = PASSWORD) {
  return app.inject({ method: "POST", url: "/portal/auth/login", payload: { phone, password } });
}

async function tokenFor(phone: string) {
  const res = await signIn(phone);
  expect(res.statusCode).toBe(200);
  return res.json().token as string;
}

async function upload(token: string, purpose: "RECEIPT" | "BALANCE_SCREENSHOT", data = PNG) {
  const res = await app.inject({ method: "POST", url: "/finance/uploads", headers: bearer(token), payload: { purpose, fileName: "../../etc/receipt photo.png", dataBase64: data } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().file.id as string;
}

beforeAll(async () => {
  app = Fastify();
  registerAllRoutes(app, prisma, {
    otpService: new DummyOtpService(),
    paymentService: new DummyPaymentService(),
    financeAlert: async (_p, entry) => {
      alerts.push(entry);
      return { sent: 1, failed: 0, recipients: 1 };
    },
  });
  await app.ready();
  admin = await prisma.user.create({ data: { phone: uniqueGhanaPhone(), name: "Owner Admin", role: "ADMIN" } });
  userIds.push(admin.id);
});

afterAll(async () => {
  // Finance rows are locked by triggers; only an explicit unlock clears test data.
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`SET LOCAL campusride.finance_unlock = 'on'`),
    prisma.financeBalanceCheck.deleteMany({ where: { accountId: { in: accountIds } } }),
    prisma.financeFile.deleteMany({ where: { OR: [{ entry: { accountId: { in: accountIds } } }, { uploadedById: { in: [...portalIds, admin.id] } }] } }),
    prisma.financeEntry.deleteMany({ where: { correctsId: { not: null }, accountId: { in: accountIds } } }),
    prisma.financeEntry.deleteMany({ where: { accountId: { in: accountIds } } }),
    prisma.financeAccount.deleteMany({ where: { id: { in: accountIds } } }),
  ]);
  await prisma.adminAuditLog.deleteMany({ where: { actor: { in: [...portalIds, admin.id] } } });
  await prisma.portalUser.deleteMany({ where: { id: { in: portalIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
});

describe("passwords", () => {
  it("hash with a salt and verify", async () => {
    const a = await hashPassword(PASSWORD);
    const b = await hashPassword(PASSWORD);
    expect(a).not.toBe(b);
    expect(a).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, a)).toBe(true);
    expect(await verifyPassword("wrong password!", a)).toBe(false);
    expect(await verifyPassword(PASSWORD, "garbage")).toBe(false);
  });
});

describe("portal sign-in", () => {
  it("only an admin creates portal users; short passwords are refused", async () => {
    const res = await app.inject({ method: "POST", url: "/admin/portal-users", headers: adminAuth(), payload: { name: "X", phone: uniqueGhanaPhone(), role: "FINANCE", password: "short" } });
    expect(res.statusCode).toBe(400);
    const stored = await createPortalUser("FINANCE", "Bill Finance");
    const row = await prisma.portalUser.findUniqueOrThrow({ where: { id: stored.id } });
    expect(row.passwordHash.startsWith("scrypt$")).toBe(true);
  });

  it("phone + password; a wrong one gets the same answer as an unknown number; all are logged", async () => {
    const bill = await createPortalUser("FINANCE", "Bill Two");
    const wrong = await signIn(bill.phone, "not the password");
    const unknown = await signIn(uniqueGhanaPhone(), "not the password");
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    const ok = await signIn(bill.phone);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ user: { name: "Bill Two", role: "FINANCE" } });
    expect(ok.json().token).toMatch(/^crp_[0-9a-f]{64}$/);
    const log = await prisma.adminAuditLog.findMany({ where: { actor: bill.id } });
    expect(log.map((l) => l.action).sort()).toEqual(["portal.login.failure", "portal.login.success"]);
    expect(log.find((l) => l.action === "portal.login.failure")!.reason).toBe("bad_password");
  });

  it("is rate-limited per number", async () => {
    const isaac = await createPortalUser("INVESTOR", "Isaac Limit");
    let last = 0;
    for (let i = 0; i < 100 && last !== 429; i++) last = (await signIn(isaac.phone, "wrong wrong wrong")).statusCode;
    expect(last).toBe(429);
  });

  it("lasts 30 days from the last use, renewed on each use", async () => {
    const isaac = await createPortalUser("INVESTOR", "Isaac Slide");
    const login = await signIn(isaac.phone);
    const token = login.json().token as string;
    expect(login.json().sessionDays).toBe(30);
    const DAY = 24 * 60 * 60_000;
    const session = () => prisma.portalSession.findFirstOrThrow({ where: { portalUserId: isaac.id } });
    expect((await session()).expiresAt.getTime() - Date.now()).toBeGreaterThan(30 * DAY - 60_000);

    // Last used 29 days ago, 1 day left: using it now gives another 30 days.
    await prisma.portalSession.updateMany({ where: { portalUserId: isaac.id }, data: { lastActiveAt: new Date(Date.now() - 29 * DAY), expiresAt: new Date(Date.now() + DAY) } });
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(token) })).statusCode).toBe(200);
    expect((await session()).expiresAt.getTime() - Date.now()).toBeGreaterThan(30 * DAY - 60_000);

    // Unused for more than 30 days: ended, for good.
    await prisma.portalSession.updateMany({ where: { portalUserId: isaac.id }, data: { lastActiveAt: new Date(Date.now() - 31 * DAY), expiresAt: new Date(Date.now() - DAY) } });
    const ended = await app.inject({ method: "GET", url: "/portal/me", headers: bearer(token) });
    expect(ended.statusCode).toBe(401);
    expect(ended.json()).toMatchObject({ code: "PORTAL_SESSION_ENDED", reason: "expired" });
    expect((await session()).revokedAt).not.toBeNull();
  });

  it("Sign out everywhere (by an admin) ends every session of that portal user at once", async () => {
    const bill = await createPortalUser("FINANCE", "Bill Everywhere");
    const t1 = await tokenFor(bill.phone);
    const t2 = await tokenFor(bill.phone);
    const list = (await app.inject({ method: "GET", url: "/admin/portal-users", headers: adminAuth() })).json().users as Array<{ id: string; activeSessions: number }>;
    expect(list.find((u) => u.id === bill.id)!.activeSessions).toBe(2);
    const res = await app.inject({ method: "POST", url: `/admin/portal-users/${bill.id}/sign-out`, headers: adminAuth(), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json().ended).toBe(2);
    for (const t of [t1, t2]) expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(t) })).statusCode).toBe(401);
    // They can sign in again (it's not turning them off).
    expect((await signIn(bill.phone)).statusCode).toBe(200);
    expect(await prisma.adminAuditLog.count({ where: { target: bill.id, action: "portal_user.sign_out" } })).toBe(1);
  });

  it("ends at once on a password reset, and when turned off", async () => {
    const isaac = await createPortalUser("INVESTOR", "Isaac Reset");
    const second = await tokenFor(isaac.phone);
    await app.inject({ method: "POST", url: `/admin/portal-users/${isaac.id}/password`, headers: adminAuth(), payload: { password: "a brand new password" } });
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(second) })).statusCode).toBe(401);
    expect((await signIn(isaac.phone)).statusCode).toBe(401);

    const third = (await signIn(isaac.phone, "a brand new password")).json().token as string;
    await app.inject({ method: "POST", url: `/admin/portal-users/${isaac.id}/disable`, headers: adminAuth(), payload: {} });
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(third) })).statusCode).toBe(401);
    expect((await signIn(isaac.phone, "a brand new password")).statusCode).toBe(403);
    await app.inject({ method: "POST", url: `/admin/portal-users/${isaac.id}/enable`, headers: adminAuth(), payload: {} });
    expect((await signIn(isaac.phone, "a brand new password")).statusCode).toBe(200);
  });

  it("an unknown portal token says the session is over (the site signs out only on that code)", async () => {
    const res = await app.inject({ method: "GET", url: "/portal/me", headers: bearer(`crp_${"0".repeat(64)}`) });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("PORTAL_SESSION_ENDED");
  });

  it("signing out in one browser leaves the same person's other browsers signed in", async () => {
    const bill = await createPortalUser("FINANCE", "Bill Two Browsers");
    const chrome = await tokenFor(bill.phone);
    const safari = await tokenFor(bill.phone);
    await app.inject({ method: "POST", url: "/portal/auth/logout", headers: bearer(safari), payload: {} });
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(safari) })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(chrome) })).statusCode).toBe(200);
  });

  it("sign-out ends the session", async () => {
    const bill = await createPortalUser("FINANCE", "Bill Out");
    const token = await tokenFor(bill.phone);
    expect((await app.inject({ method: "POST", url: "/portal/auth/logout", headers: bearer(token), payload: {} })).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: "/portal/me", headers: bearer(token) })).statusCode).toBe(401);
  });
});

describe("finance books", () => {
  let bill: string;
  let isaac: string;
  let main: string;
  let float: string;

  async function submit(token: string, payload: object) {
    return app.inject({ method: "POST", url: "/finance/entries", headers: bearer(token), payload });
  }

  beforeAll(async () => {
    bill = await tokenFor((await createPortalUser("FINANCE", "Bill Books")).phone);
    isaac = await tokenFor((await createPortalUser("INVESTOR", "Isaac Books")).phone);
    const stamp = Date.now();
    for (const [name, holder] of [
      [`Main ${stamp}`, "Owner"],
      [`Float ${stamp}`, "Bill"],
    ]) {
      const res = await app.inject({ method: "POST", url: "/admin/finance/accounts", headers: adminAuth(), payload: { name, holder } });
      expect(res.statusCode).toBe(201);
      accountIds.push(res.json().account.id);
    }
    [main, float] = accountIds as [string, string];
  });

  it("files: only images and PDFs, by their bytes; names cleaned; an unused upload is the uploader's only", async () => {
    const bad = await app.inject({ method: "POST", url: "/finance/uploads", headers: bearer(bill), payload: { purpose: "RECEIPT", fileName: "x.png", dataBase64: Buffer.from("<html>").toString("base64") } });
    expect(bad.statusCode).toBe(415);
    const id = await upload(bill, "RECEIPT", PDF);
    const meta = await prisma.financeFile.findUniqueOrThrow({ where: { id } });
    expect(meta).toMatchObject({ mimeType: "application/pdf", fileName: "receipt photo.pdf" });
    expect((await app.inject({ method: "GET", url: `/finance/files/${id}`, headers: bearer(isaac) })).statusCode).toBe(404);
    const mine = await app.inject({ method: "GET", url: `/finance/files/${id}`, headers: bearer(bill) });
    expect(mine.statusCode).toBe(200);
    expect(mine.headers["content-type"]).toBe("application/pdf");
    expect(mine.headers["cache-control"]).toBe("private, no-store");
    // The investor can't upload.
    expect((await app.inject({ method: "POST", url: "/finance/uploads", headers: bearer(isaac), payload: { purpose: "RECEIPT", fileName: "x.png", dataBase64: PNG } })).statusCode).toBe(403);
  });

  it("an account needs its opening balance (with a screenshot) before anything else", async () => {
    const early = await submit(bill, {
      type: "OUT", accountId: float, amountPesewas: 100, occurredAt: new Date().toISOString(), category: "TRANSPORT", description: "Taxi", counterparty: "Driver", method: "CASH",
      receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 0, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }],
    });
    expect(early.statusCode).toBe(409);
    for (const [acc, amount] of [
      [main, 1_000_000],
      [float, 500_000],
    ] as const) {
      const res = await submit(bill, { type: "OPENING", accountId: acc, amountPesewas: amount, occurredAt: new Date().toISOString(), balances: [{ accountId: acc, balancePesewas: amount, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }] });
      expect(res.statusCode, res.body).toBe(201);
    }
    const again = await submit(bill, { type: "OPENING", accountId: main, amountPesewas: 1, occurredAt: new Date().toISOString(), balances: [{ accountId: main, balancePesewas: 1, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }] });
    expect(again.statusCode).toBe(409);
  });

  it("every field is required: receipt, category, description, paid to, method, balance and screenshot", async () => {
    const base = { type: "OUT", accountId: float, amountPesewas: 20_000, occurredAt: new Date().toISOString(), category: "DRIVER_TOP_UPS", description: "Top-up", counterparty: "Driver 3", method: "MOMO" };
    const shot = () => upload(bill, "BALANCE_SCREENSHOT");
    expect((await submit(bill, { ...base, receiptFileIds: [], balances: [{ accountId: float, balancePesewas: 480_000, screenshotFileId: await shot() }] })).json().error).toMatch(/receipt/);
    expect((await submit(bill, { ...base, receiptFileIds: [await upload(bill, "RECEIPT")], balances: [] })).json().error).toMatch(/balance/);
    expect((await submit(bill, { ...base, description: " ", receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 1, screenshotFileId: await shot() }] })).statusCode).toBe(400);
    expect((await submit(bill, { ...base, method: null, receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 1, screenshotFileId: await shot() }] })).statusCode).toBe(400);
    expect((await submit(bill, { ...base, category: "INVESTMENT", receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 1, screenshotFileId: await shot() }] })).statusCode).toBe(400);
    // A receipt used as a screenshot (wrong purpose), or someone else's file, is refused.
    const receipt = await upload(bill, "RECEIPT");
    expect((await submit(bill, { ...base, receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 1, screenshotFileId: receipt }] })).statusCode).toBe(400);
    // The investor can't submit at all.
    expect((await submit(isaac, { ...base, receiptFileIds: [], balances: [] })).statusCode).toBe(403);
  });

  let outId: string;

  it("checks the typed balance: exact, then a mismatch flagged in red everywhere", async () => {
    const exact = await submit(bill, {
      type: "OUT", accountId: float, amountPesewas: 20_000, occurredAt: new Date().toISOString(), category: "DRIVER_TOP_UPS", description: "Top-up for Friday", counterparty: "Driver 3", method: "MOMO",
      receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: float, balancePesewas: 480_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }],
    });
    expect(exact.statusCode).toBe(201);
    expect(exact.json().entry).toMatchObject({ flagged: false, checks: [{ expectedPesewas: 480_000, diffPesewas: 0, status: "ok" }] });

    const off = await submit(bill, {
      type: "OUT", accountId: float, amountPesewas: 10_000, occurredAt: new Date().toISOString(), category: "MARKETING", description: "Flyers", counterparty: "Print shop", method: "CASH",
      receiptFileIds: [await upload(bill, "RECEIPT"), await upload(bill, "RECEIPT", PDF)], balances: [{ accountId: float, balancePesewas: 460_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }],
    });
    const entry = off.json().entry as EntryView;
    outId = entry.id;
    expect(entry.flagged).toBe(true);
    expect(entry.checks[0]).toMatchObject({ expectedPesewas: 470_000, typedPesewas: 460_000, diffPesewas: -10_000, status: "open" });
    expect(entry.receipts).toHaveLength(2);
    expect(alertText(entry, "https://finance.example")).toBe(
      `CampusRide MISMATCH: GHS 100 out - Marketing. ${entry.account.name} balance GHS 4,600 (GHS 100 missing). Details: https://finance.example/finance?entry=${entry.id}`,
    );
    expect(alerts.at(-1)!.id).toBe(entry.id);

    const summary = (await app.inject({ method: "GET", url: "/finance/summary", headers: bearer(isaac) })).json();
    const acc = summary.accounts.find((a: { id: string }) => a.id === float);
    expect(acc).toMatchObject({ balancePesewas: 460_000, expectedPesewas: 470_000, differenceText: "GH₵100 missing", openFlags: 1 });
    expect(summary.mismatches.list.some((m: { entryId: string }) => m.entryId === outId)).toBe(true);
    const flagged = (await app.inject({ method: "GET", url: "/finance/entries?flagged=true", headers: bearer(isaac) })).json().entries;
    expect(flagged.map((e: { id: string }) => e.id)).toContain(outId);
  });

  it("entries are locked: no route changes them and the database refuses", async () => {
    await expect(prisma.financeEntry.update({ where: { id: outId }, data: { amountPesewas: 1 } })).rejects.toThrow(/locked/);
    await expect(prisma.financeEntry.delete({ where: { id: outId } })).rejects.toThrow(/locked/);
    await expect(prisma.financeBalanceCheck.updateMany({ where: { entryId: outId }, data: { typedPesewas: 470_000 } })).rejects.toThrow(/locked/);
    const file = await prisma.financeFile.findFirstOrThrow({ where: { entryId: outId } });
    await expect(prisma.financeFile.delete({ where: { id: file.id } })).rejects.toThrow(/locked/);
    expect((await app.inject({ method: "PATCH", url: `/finance/entries/${outId}`, headers: adminAuth(), payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/finance/entries/${outId}`, headers: adminAuth() })).statusCode).toBe(404);
  });

  it("a correction with a reason clears the flag; both entries stay", async () => {
    const res = await submit(bill, {
      type: "CORRECTION", accountId: float, correctsId: outId, amountPesewas: 20_000, correctionReason: "The flyers cost GH₵200, not GH₵100", occurredAt: new Date().toISOString(),
      balances: [{ accountId: float, balancePesewas: 460_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }],
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().entry).toMatchObject({ correctionDeltaPesewas: 10_000, flagged: false, corrects: { id: outId } });
    const original = (await app.inject({ method: "GET", url: `/finance/entries/${outId}`, headers: bearer(isaac) })).json().entry;
    expect(original.checks[0].status).toBe("cleared");
    expect(original.amountInForcePesewas).toBe(20_000);
    expect(original.correctedBy).toHaveLength(1);
    const summary = (await app.inject({ method: "GET", url: "/finance/summary", headers: adminAuth() })).json();
    expect(summary.accounts.find((a: { id: string }) => a.id === float)).toMatchObject({ balancePesewas: 460_000, expectedPesewas: 460_000, openFlags: 0 });
  });

  it("a transfer needs both balances and screenshots", async () => {
    const one = await submit(bill, {
      type: "TRANSFER", accountId: main, toAccountId: float, amountPesewas: 100_000, occurredAt: new Date().toISOString(), description: "Float top-up", counterparty: "Operations float", method: "BANK",
      receiptFileIds: [await upload(bill, "RECEIPT")], balances: [{ accountId: main, balancePesewas: 900_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") }],
    });
    expect(one.statusCode).toBe(400);
    const both = await submit(bill, {
      type: "TRANSFER", accountId: main, toAccountId: float, amountPesewas: 100_000, occurredAt: new Date().toISOString(), description: "Float top-up", counterparty: "Operations float", method: "BANK",
      receiptFileIds: [await upload(bill, "RECEIPT")],
      balances: [
        { accountId: main, balancePesewas: 900_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") },
        { accountId: float, balancePesewas: 560_000, screenshotFileId: await upload(bill, "BALANCE_SCREENSHOT") },
      ],
    });
    expect(both.statusCode, both.body).toBe(201);
    expect(both.json().entry.checks.map((c: { diffPesewas: number }) => c.diffPesewas)).toEqual([0, 0]);
  });

  it("totals for a range: in, out by category, transfers", async () => {
    const from = new Date(Date.now() - 60 * 60_000).toISOString();
    const to = new Date(Date.now() + 60 * 60_000).toISOString();
    const t = (await app.inject({ method: "GET", url: `/finance/summary?from=${from}&to=${to}`, headers: bearer(isaac) })).json().totals;
    expect(t.outByCategory.find((c: { category: string }) => c.category === "MARKETING").pesewas).toBeGreaterThanOrEqual(20_000);
    expect(t.transferredPesewas).toBeGreaterThanOrEqual(100_000);
  });

  it("the investor opens receipts read-only; opening is logged", async () => {
    const entry = (await app.inject({ method: "GET", url: `/finance/entries/${outId}`, headers: bearer(isaac) })).json().entry;
    const file = entry.receipts[0].id;
    expect((await app.inject({ method: "GET", url: `/finance/files/${file}`, headers: bearer(isaac) })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/finance/files/${file}?download=true`, headers: bearer(isaac) })).headers["content-disposition"]).toMatch(/^attachment/);
    const rows = await prisma.adminAuditLog.findMany({ where: { target: file } });
    expect(rows.map((r) => r.action).sort()).toEqual(["file.download", "file.open"]);
  });

  it("alert recipients are editable and include active investors", async () => {
    const res = await app.inject({ method: "PUT", url: "/admin/finance/alerts", headers: adminAuth(), payload: { admins: false, investors: true, extraPhones: ["024 412 3456"] } });
    expect(res.statusCode).toBe(200);
    const recipients = res.json().recipients as Array<{ phone: string; label: string }>;
    expect(recipients.some((r) => r.label === "Investor: Isaac Books")).toBe(true);
    expect(recipients.some((r) => r.phone === "+233244123456")).toBe(true);
    await prisma.financeAlertSetting.deleteMany({});
  });
});

describe("activity log", () => {
  it("records page views and lists by person, with IP and device", async () => {
    const bill = await createPortalUser("FINANCE", "Bill Pages");
    const token = await tokenFor(bill.phone);
    await app.inject({ method: "POST", url: "/activity/page-view", headers: { ...bearer(token), "user-agent": "TestBrowser/1" }, payload: { path: "/finance?phone=0244" } });
    const res = await app.inject({ method: "GET", url: `/admin/activity?actor=${bill.id}`, headers: adminAuth() });
    const rows = res.json().rows as Array<{ action: string; target: string; userAgent: string | null; actor: { name: string } }>;
    const view = rows.find((r) => r.action === "page.view")!;
    expect(view).toMatchObject({ target: "/finance", userAgent: "TestBrowser/1", actor: { name: "Bill Pages" } });
    expect(rows.some((r) => r.action === "portal.login.success")).toBe(true);
    const logins = (await app.inject({ method: "GET", url: `/admin/activity?actor=${bill.id}&kind=logins`, headers: adminAuth() })).json().rows;
    expect(logins.every((r: { action: string }) => r.action.includes("login"))).toBe(true);
    // Admin only.
    expect((await app.inject({ method: "GET", url: "/admin/activity", headers: bearer(token) })).statusCode).toBe(401);
  });

  it("an admin's changes are logged even where the route writes no row of its own", async () => {
    await app.inject({ method: "POST", url: "/admin/portal-users", headers: adminAuth(), payload: { name: "Logged", phone: uniqueGhanaPhone(), role: "INVESTOR", password: PASSWORD } }).then((r) => portalIds.push(r.json().user.id));
    const rows = await prisma.adminAuditLog.findMany({ where: { actor: admin.id } });
    expect(rows.some((r) => r.action === "portal_user.create")).toBe(true);
  });
});
