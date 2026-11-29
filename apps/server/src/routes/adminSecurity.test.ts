/**
 * Stage 3: who may use the admin site, how long an admin session lasts, and
 * the record of every attempt to sign in to it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { prisma } from "../db/prisma";
import { config } from "../config";
import { registerAllRoutes } from "./index";
import { DummyOtpService } from "../services/otp/DummyOtpService";
import { DummyPaymentService } from "../services/payment/DummyPaymentService";
import { CapturingOtpService } from "../services/auth/testFixtures";
import { registerAuthRoutes } from "./auth";
import { signAccessToken, signVerificationToken } from "../services/auth/tokens";
import { forgetLiveLogins, refresh, reportedSessionEnd } from "../services/auth/authService";
import { adminPhoneAllowed, maskPhone } from "../services/auth/adminAccess";
import { forgetAccount } from "../services/auth/accountStatus";
import { createTestUser } from "../services/ride/testFixtures";
import { uniqueGhanaPhone } from "../test/testPhone";

let app: FastifyInstance;
let otpApp: FastifyInstance;
const otp = new CapturingOtpService();
const userIds: string[] = [];
const allowlist = config.adminPhoneAllowlist.phones;

beforeAll(async () => {
  app = Fastify();
  registerAllRoutes(app, prisma, {
    otpService: new DummyOtpService(),
    paymentService: new DummyPaymentService(),
  });
  await app.ready();
  // The same auth routes with a code we can read back.
  otpApp = Fastify();
  registerAuthRoutes(otpApp, prisma, otp);
  await otpApp.ready();
});

afterEach(() => {
  allowlist.splice(0, allowlist.length);
});

afterAll(async () => {
  await prisma.adminAuditLog.deleteMany({
    where: { OR: [{ actor: { in: userIds } }, { target: { in: userIds } }] },
  });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await app.close();
  await otpApp.close();
});

async function account(role: "RIDER" | "ADMIN") {
  const created = await createTestUser("RIDER");
  const user =
    role === "ADMIN"
      ? await prisma.user.update({ where: { id: created.id }, data: { role: "ADMIN" } })
      : created;
  userIds.push(user.id);
  return user;
}

const ADMIN_SITE = {
  "x-campusride-client": "admin",
  "user-agent": "Mozilla/5.0 (Macintosh) Chrome/155.0",
};

function loginRequest(phone: string, headers: Record<string, string> = ADMIN_SITE) {
  return app.inject({
    method: "POST",
    url: "/auth/login",
    remoteAddress: "41.66.200.17",
    headers,
    payload: { phone, verifiedToken: signVerificationToken({ phone, purpose: "LOGIN" }) },
  });
}

async function loginEvents(target: string) {
  return prisma.adminAuditLog.findMany({
    where: { action: { startsWith: "admin.login." }, OR: [{ actor: target }, { target }] },
    orderBy: { timestamp: "asc" },
  });
}

// ─── The allowlist ────────────────────────────────────────────────────────

describe("ADMIN_PHONE_ALLOWLIST", () => {
  it("in production, an empty list lets nobody in; elsewhere it lets any admin in", () => {
    const empty = { phones: [], invalid: [] };
    expect(adminPhoneAllowed("+233241234567", empty, "production")).toBe(false);
    expect(adminPhoneAllowed("+233241234567", empty, "development")).toBe(true);
    const list = { phones: ["+233241234567"], invalid: [] };
    expect(adminPhoneAllowed("+233241234567", list, "production")).toBe(true);
    expect(adminPhoneAllowed("+233200000000", list, "production")).toBe(false);
  });

  it("an ADMIN account off the list gets the same 403 as a rider on every admin route", async () => {
    const listed = await account("ADMIN");
    const unlisted = await account("ADMIN");
    allowlist.push(listed.phone);
    const as = (u: { id: string }) => ({
      authorization: `Bearer ${signAccessToken({ userId: u.id, role: "ADMIN" })}`,
    });

    expect(
      (await app.inject({ method: "GET", url: "/admin/rides", headers: as(listed) })).statusCode,
    ).toBe(200);
    const refused = await app.inject({ method: "GET", url: "/admin/rides", headers: as(unlisted) });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: "Admin role required" });
  });

  it("an ADMIN account off the list can't even log in, and the attempt is recorded", async () => {
    const unlisted = await account("ADMIN");
    allowlist.push(uniqueGhanaPhone());
    const res = await loginRequest(unlisted.phone);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "This account can't use the admin site.",
      code: "ADMIN_NOT_ALLOWED",
    });
    expect(res.json().accessToken).toBeUndefined();
    const events = await loginEvents(unlisted.id);
    expect(events.at(-1)).toMatchObject({
      action: "admin.login.failure",
      reason: "not_allowlisted",
      ip: "41.66.200.17",
    });
  });

  it("taking a number off the list ends its admin session at the next renewal", async () => {
    const admin = await account("ADMIN");
    allowlist.push(admin.phone);
    const session = (await loginRequest(admin.phone)).json();
    allowlist.splice(0, allowlist.length, uniqueGhanaPhone());
    forgetAccount(admin.id);

    const res = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      payload: { refreshToken: session.refreshToken },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe("ADMIN_SESSION_ENDED");
    expect(await prisma.refreshToken.count({ where: { userId: admin.id, revokedAt: null } })).toBe(
      0,
    );
  });
});

// ─── Admin sessions ───────────────────────────────────────────────────────

describe("admin sessions: 30 days from the last use", () => {
  const s = config.adminSession;
  const DAY = 24 * 60 * 60_000;
  const get = (url: string, token: string) => app.inject({ method: "GET", url, headers: { authorization: `Bearer ${token}` } });
  const post = (url: string, token: string) => app.inject({ method: "POST", url, headers: { authorization: `Bearer ${token}` }, payload: {} });

  it("an admin gets a 10-minute access token naming its login, and a refresh token good for 30 days", async () => {
    const admin = await account("ADMIN");
    const before = Date.now();
    const res = await loginRequest(admin.phone);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(s.days).toBe(30);

    const access = jwt.decode(body.accessToken) as { exp: number; iat: number; sid?: string };
    expect(access.exp - access.iat).toBe(s.accessTokenMinutes * 60);
    const stored = await prisma.refreshToken.findFirstOrThrow({ where: { userId: admin.id, revokedAt: null } });
    expect(access.sid).toBe(stored.familyId);
    expect(stored.expiresAt.getTime() - before).toBeGreaterThanOrEqual(30 * DAY - 5_000);
    expect(stored.expiresAt.getTime() - before).toBeLessThanOrEqual(30 * DAY + 5_000);
    // Reported to the site as at most 20 days ahead; the database keeps the real 30.
    expect(Math.abs(Date.parse(body.sessionExpiresAt) - (before + 20 * DAY))).toBeLessThan(5_000);
  });

  it("each renewal moves the end 30 days ahead: used every few weeks, it never ends", async () => {
    const admin = await account("ADMIN");
    let tokens = (await loginRequest(admin.phone)).json() as { refreshToken: string; sessionExpiresAt?: string };
    const t0 = Date.now();
    for (const day of [29, 58, 87]) {
      const at = new Date(t0 + day * DAY);
      tokens = await refresh(prisma, tokens.refreshToken, at);
      const live = await prisma.refreshToken.findFirstOrThrow({ where: { userId: admin.id, revokedAt: null }, orderBy: { createdAt: "desc" } });
      expect(live.expiresAt.getTime() - at.getTime()).toBeGreaterThanOrEqual(30 * DAY - 1_000);
      expect(Date.parse(tokens.sessionExpiresAt!) - at.getTime()).toBe(20 * DAY);
    }
  });

  it("never reports an end more than 20 days ahead (old tabs' timers overflow past ~24.8 days)", () => {
    const now = new Date("2026-11-29T10:00:00Z");
    expect(reportedSessionEnd(new Date(now.getTime() + 30 * DAY), now).getTime() - now.getTime()).toBe(20 * DAY);
    expect(reportedSessionEnd(new Date(now.getTime() + 3 * DAY), now).getTime() - now.getTime()).toBe(3 * DAY);
    expect(20 * DAY).toBeLessThan(2 ** 31 - 1);
  });

  it("two tabs renewing the same token at once: both get working tokens, the login stays", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    const [a, b] = await Promise.all([refresh(prisma, login.refreshToken), refresh(prisma, login.refreshToken)]);
    for (const t of [a, b]) {
      expect((await get("/admin/drivers/pending", t.accessToken)).statusCode).toBe(200);
      const next = await refresh(prisma, t.refreshToken);
      expect((await get("/admin/drivers/pending", next.accessToken)).statusCode).toBe(200);
    }
  });

  it("a renewal whose answer was lost is honoured when retried, even hours later (laptop asleep)", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    // The server renewed, but the answer never reached the site (network error).
    await refresh(prisma, login.refreshToken);
    // Retried 8 hours later with the old token: still signed in.
    const later = new Date(Date.now() + 8 * 60 * 60_000);
    const retried = await refresh(prisma, login.refreshToken, later);
    expect(retried.accessToken).toBeTruthy();
    const again = await refresh(prisma, retried.refreshToken, new Date(later.getTime() + 60_000));
    expect(again.refreshToken).toBeTruthy();
    // And the route answers a genuinely ended login with code SESSION_ENDED, the only thing the site signs out on.
    await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: again.refreshToken } });
    const ended = await app.inject({ method: "POST", url: "/auth/refresh", payload: { refreshToken: again.refreshToken } });
    expect(ended.statusCode).toBe(401);
    expect(ended.json().code).toBe("SESSION_ENDED");
  });

  it("a stale copy of a token is refused without signing the real holder out", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    const t1 = await refresh(prisma, login.refreshToken);
    const t2 = await refresh(prisma, t1.refreshToken);
    // The original token's login has moved on twice, and long ago: refused.
    await expect(refresh(prisma, login.refreshToken, new Date(Date.now() + 60 * 60_000))).rejects.toMatchObject({ name: "RefreshTokenReuseError" });
    // The real holder carries on.
    expect((await refresh(prisma, t2.refreshToken)).accessToken).toBeTruthy();
  });

  it("signing out in one browser leaves the other browsers signed in", async () => {
    const admin = await account("ADMIN");
    const chrome = (await loginRequest(admin.phone)).json();
    const safari = (await loginRequest(admin.phone)).json();
    const out = await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: safari.refreshToken } });
    expect(out.statusCode).toBe(200);
    forgetLiveLogins();
    expect((await get("/admin/drivers/pending", safari.accessToken)).statusCode).toBe(401);
    expect((await get("/admin/drivers/pending", chrome.accessToken)).statusCode).toBe(200);
    expect((await refresh(prisma, chrome.refreshToken)).accessToken).toBeTruthy();
  });

  it("signing out with a token a lost renewal already swapped still ends that browser's login", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    const renewed = await refresh(prisma, login.refreshToken); // answer "lost": the site still holds the old token
    const out = await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: login.refreshToken } });
    expect(out.statusCode).toBe(200);
    await expect(refresh(prisma, renewed.refreshToken)).rejects.toBeTruthy();
  });

  it("a deploy with a new JWT_SECRET doesn't sign anyone out: the old access token is refused, renewal works", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    const before = config.jwtSecret;
    (config as { jwtSecret: string }).jwtSecret = `${before}-rotated`;
    try {
      expect((await get("/admin/drivers/pending", login.accessToken)).statusCode).toBe(401);
      const renewed = await refresh(prisma, login.refreshToken);
      expect((await get("/admin/drivers/pending", renewed.accessToken)).statusCode).toBe(200);
    } finally {
      (config as { jwtSecret: string }).jwtSecret = before;
    }
  });

  it("unused for more than 30 days, it has ended", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    await expect(refresh(prisma, login.refreshToken, new Date(Date.now() + 31 * DAY))).rejects.toMatchObject({
      name: "InvalidRefreshTokenError",
    });
  });

  it("signing out stops the access token at once, not after its 10 minutes", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    expect((await get("/admin/drivers/pending", login.accessToken)).statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/auth/logout", payload: { refreshToken: login.refreshToken } });
    forgetLiveLogins();
    expect((await get("/admin/drivers/pending", login.accessToken)).statusCode).toBe(401);
  });

  it("Sign out everywhere ends every login of the admin, this one included, and only theirs", async () => {
    const admin = await account("ADMIN");
    const other = await account("ADMIN");
    const a1 = (await loginRequest(admin.phone)).json();
    const a2 = (await loginRequest(admin.phone)).json();
    const o1 = (await loginRequest(other.phone)).json();
    const res = await post("/admin/me/sign-out-everywhere", a1.accessToken);
    expect(res.statusCode).toBe(200);
    expect(res.json().ended).toBe(2);
    for (const t of [a1, a2]) {
      expect((await get("/admin/drivers/pending", t.accessToken)).statusCode).toBe(401);
      await expect(refresh(prisma, t.refreshToken)).rejects.toBeTruthy();
    }
    expect((await get("/admin/drivers/pending", o1.accessToken)).statusCode).toBe(200);
    expect(await prisma.adminAuditLog.count({ where: { actor: admin.id, action: "admin.sign_out_everywhere" } })).toBe(1);
  });

  it("taking the number off the allowlist still ends the login at the next renewal", async () => {
    const admin = await account("ADMIN");
    const login = (await loginRequest(admin.phone)).json();
    allowlist.push("+233200000999");
    await expect(refresh(prisma, login.refreshToken)).rejects.toMatchObject({ name: "AdminSessionEndedError", reason: "not_allowlisted" });
  });

  it("riders keep their usual sessions", async () => {
    const rider = await account("RIDER");
    const res = await loginRequest(rider.phone, {});
    const body = res.json();
    expect(body.sessionExpiresAt).toBeUndefined();
    const access = jwt.decode(body.accessToken) as { exp: number; iat: number };
    expect(access.exp - access.iat).toBe(30 * 60);
  });
});

// ─── Logging in through the admin site ────────────────────────────────────

describe("the admin site's login", () => {
  it("gives a rider no session, says why, and records the attempt with IP and device", async () => {
    const rider = await account("RIDER");
    const res = await loginRequest(rider.phone);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "This account is not an administrator.",
      code: "NOT_AN_ADMIN",
    });
    expect(await prisma.refreshToken.count({ where: { userId: rider.id } })).toBe(0);
    expect((await loginEvents(rider.id)).at(-1)).toMatchObject({
      action: "admin.login.failure",
      reason: "not_admin",
      ip: "41.66.200.17",
      userAgent: ADMIN_SITE["user-agent"],
    });
  });

  it("the same rider logging in through the rider app is not recorded", async () => {
    const rider = await account("RIDER");
    expect((await loginRequest(rider.phone, {})).statusCode).toBe(200);
    expect(await loginEvents(rider.id)).toHaveLength(0);
  });
});

describe("the record of admin sign-ins", () => {
  it("records a code sent, a wrong code and a success for an admin's number — from any app", async () => {
    const admin = await account("ADMIN");
    const post = (url: string, payload: object) =>
      otpApp.inject({
        method: "POST",
        url,
        payload,
        remoteAddress: "102.176.65.3",
        headers: { "user-agent": "okhttp/4.12" },
      });

    expect(
      (await post("/auth/request-otp", { phone: admin.phone, purpose: "LOGIN" })).statusCode,
    ).toBe(200);
    const wrong = otp.codeFor(admin.phone) === "000000" ? "111111" : "000000";
    expect(
      (await post("/auth/verify-otp", { phone: admin.phone, code: wrong, purpose: "LOGIN" }))
        .statusCode,
    ).toBe(400);
    const { verifiedToken } = (
      await post("/auth/verify-otp", {
        phone: admin.phone,
        code: otp.codeFor(admin.phone),
        purpose: "LOGIN",
      })
    ).json();
    expect((await post("/auth/login", { phone: admin.phone, verifiedToken })).statusCode).toBe(200);

    const events = await loginEvents(admin.id);
    expect(events.map((e) => [e.action, e.reason])).toEqual([
      ["admin.login.code_sent", null],
      ["admin.login.failure", "bad_code"],
      ["admin.login.success", null],
    ]);
    expect(events.every((e) => e.ip === "102.176.65.3" && e.userAgent === "okhttp/4.12")).toBe(
      true,
    );
  });

  it("a stranger's number tried on the admin site is recorded, masked", async () => {
    const stranger = uniqueGhanaPhone();
    const since = new Date();
    const res = await loginRequest(stranger);
    expect(res.statusCode).toBe(404);
    // Masked numbers can coincide across test files (same last digits), so
    // only this attempt's row counts.
    const event = await prisma.adminAuditLog.findFirst({
      where: { target: maskPhone(stranger), reason: "no_account", timestamp: { gte: since } },
    });
    expect(event).toMatchObject({
      actor: "unknown",
      action: "admin.login.failure",
      reason: "no_account",
      target: maskPhone(stranger),
    });
    expect(event!.target).not.toContain(stranger.slice(4, 9));
    await prisma.adminAuditLog.deleteMany({ where: { target: maskPhone(stranger) } });
  });

  it("shows on GET /admin/audit/logins, newest first, to admins only", async () => {
    const admin = await account("ADMIN");
    await loginRequest(admin.phone);
    const rider = await account("RIDER");
    await loginRequest(rider.phone); // refused: not an admin

    const res = await app.inject({
      method: "GET",
      url: "/admin/audit/logins",
      headers: { authorization: `Bearer ${signAccessToken({ userId: admin.id, role: "ADMIN" })}` },
    });
    expect(res.statusCode).toBe(200);
    const logins = res.json().logins as Array<{
      outcome: string;
      reason: string | null;
      account: { id: string } | null;
      ip: string;
      at: string;
    }>;
    const mine = logins.filter((l) => l.account && [admin.id, rider.id].includes(l.account.id));
    expect(mine[0]).toMatchObject({
      outcome: "failure",
      reason: "not_admin",
      account: { id: rider.id },
      ip: "41.66.200.17",
    });
    expect(mine[1]).toMatchObject({ outcome: "success", account: { id: admin.id } });
    expect(Date.parse(logins[0]!.at)).toBeGreaterThanOrEqual(
      Date.parse(logins[logins.length - 1]!.at),
    );

    const asRider = await app.inject({
      method: "GET",
      url: "/admin/audit/logins",
      headers: { authorization: `Bearer ${signAccessToken({ userId: rider.id, role: "RIDER" })}` },
    });
    expect(asRider.statusCode).toBe(403);
  });
});
