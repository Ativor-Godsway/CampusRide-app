import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PortalRole, PrismaClient } from "@prisma/client";
import { maskPhone } from "@rida/shared";
import { useRequestValidation } from "../http/validation";
import { adminOnly, requireAdmin, requireAuth } from "../middleware/auth";
import { staffOnly } from "../middleware/staff";
import { empty, idParams, object, oneOf, phone as phoneSchema, text } from "../http/schemas";
import { normalizePhone } from "../lib/phone";
import { plainIp } from "../lib/security";
import { RULES } from "../rateLimit/rules";
import { RateLimitedError, enforce } from "../rateLimit/limiter";
import { clientIpForLimits, sendRateLimited } from "../rateLimit/reply";
import { dummyPasswordHash, hashPassword, passwordProblem, PASSWORD_MAX_LENGTH, verifyPassword } from "../services/auth/password";
import { createPortalSession, liveSessionCounts, revokeAllPortalSessions, revokePortalSession } from "../services/portal/sessions";
import { signOutEverywhere } from "../services/auth/authService";
import { recordActivity } from "../services/activity/log";
import { config } from "../config";

/**
 * Finance and investor portal accounts:
 *
 * - POST /portal/auth/login   phone + password → a portal session (rate-limited per number and per IP)
 * - POST /portal/auth/logout  ends this session
 * - GET  /portal/me           who is signed in
 * - /admin/portal-users…      admins create them, set or reset passwords, turn them off and on,
 *                             and sign them out everywhere
 * - POST /admin/me/sign-out-everywhere   an admin ends every session of their own account
 *
 * Sessions last 30 days from their last use (services/portal/sessions.ts;
 * admins: services/auth/authService.ts).
 *
 * No self-signup and no self-reset: only an admin gives out a password.
 * Every sign-in (right or wrong), sign-out and change is in the activity log.
 */

const WRONG = "Wrong phone number or password.";
const write = { limits: { user: [RULES.adminWrite] } };
const password = text(PASSWORD_MAX_LENGTH, { nonEmpty: true });

const SCHEMAS = {
  login: { body: object({ phone: phoneSchema, password }, ["phone", "password"]) },
  none: { body: empty },
  me: { querystring: empty },
  list: { querystring: empty },
  create: {
    body: object(
      { name: text(60, { nonEmpty: true }), phone: phoneSchema, role: oneOf(["FINANCE", "INVESTOR"]), password },
      ["name", "phone", "role", "password"],
    ),
  },
  password: { params: idParams, body: object({ password }, ["password"]) },
  toggle: { params: idParams, body: empty },
  mine: { body: empty },
};

function userAgent(request: FastifyRequest): string | null {
  const ua = request.headers["user-agent"];
  return typeof ua === "string" ? ua : null;
}

export function portalUserRow(u: {
  id: string;
  name: string;
  phone: string;
  role: PortalRole;
  disabledAt: Date | null;
  createdAt: Date;
  passwordSetAt: Date;
}, lastSignInAt: Date | null = null, activeSessions = 0) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    role: u.role,
    active: u.disabledAt === null,
    disabledAt: u.disabledAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
    passwordSetAt: u.passwordSetAt.toISOString(),
    lastSignInAt: lastSignInAt?.toISOString() ?? null,
    /** Browsers signed in now. */
    activeSessions,
  };
}

export function registerPortalRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  useRequestValidation(app);

  app.post("/portal/auth/login", { schema: SCHEMAS.login }, async (request, reply) => {
    const body = request.body as { phone: string; password: string };
    const phone = normalizePhone(body.phone);
    const ip = clientIpForLimits(request);
    try {
      await enforce([
        ...(phone ? [{ rule: RULES.portalLogin15m, subject: phone }] : []),
        ...(ip ? [{ rule: RULES.portalLoginIp, subject: ip }] : []),
      ]);
    } catch (err) {
      if (err instanceof RateLimitedError) {
        await recordActivity(prisma, request, { actor: "unknown", action: "portal.login.failure", target: phone ? maskPhone(phone) : "invalid number", reason: "rate_limited" });
        return sendRateLimited(reply, err.retryAfterMs);
      }
      throw err;
    }

    const user = phone ? await prisma.portalUser.findUnique({ where: { phone } }) : null;
    // Always one hash check, so a wrong number answers as slowly as a wrong password.
    const ok = await verifyPassword(body.password, user?.passwordHash ?? (await dummyPasswordHash()));
    if (!user || !ok || user.disabledAt) {
      const reason = !user ? "no_account" : !ok ? "bad_password" : "disabled";
      await recordActivity(prisma, request, {
        actor: user?.id ?? "unknown",
        action: "portal.login.failure",
        target: user?.id ?? (phone ? maskPhone(phone) : "invalid number"),
        reason,
      });
      // The same answer whatever was wrong; a disabled account says so only with the right password.
      if (user && ok && user.disabledAt) {
        return reply.code(403).send({ error: "This account has been turned off. Ask the CampusRide admin.", code: "PORTAL_USER_DISABLED" });
      }
      return reply.code(401).send({ error: WRONG, code: "PORTAL_LOGIN_FAILED" });
    }

    const session = await createPortalSession(prisma, user.id, { ip: plainIp(request.ip), userAgent: userAgent(request) });
    await recordActivity(prisma, request, { actor: user.id, action: "portal.login.success", target: user.id });
    return reply.send({
      token: session.token,
      user: { id: user.id, name: user.name, role: user.role },
      sessionExpiresAt: session.expiresAt.toISOString(),
      sessionDays: session.days,
    });
  });

  const portalSelf = staffOnly(["FINANCE", "INVESTOR"]);

  app.post("/portal/auth/logout", { onRequest: portalSelf, schema: SCHEMAS.none }, async (request, reply) => {
    await revokePortalSession(prisma, request.staff!.sessionId!);
    await recordActivity(prisma, request, { actor: request.staff!.id, action: "portal.logout", target: request.staff!.id });
    return reply.code(204).send();
  });

  app.get("/portal/me", { onRequest: portalSelf, schema: SCHEMAS.me }, async (request, reply) => {
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { id: request.staff!.id }, select: { id: true, name: true, role: true } });
    return reply.send({ user, sessionDays: config.portalSession.days });
  });

  // ── Admin: Settings → Portal users ───────────────────────────────────────

  const gate = { onRequest: [requireAuth, adminOnly] };

  app.get("/admin/portal-users", { ...gate, schema: SCHEMAS.list }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const users = await prisma.portalUser.findMany({ orderBy: [{ role: "asc" }, { createdAt: "asc" }] });
    const last = await prisma.portalSession.groupBy({ by: ["portalUserId"], _max: { createdAt: true } });
    const lastBy = new Map(last.map((l) => [l.portalUserId, l._max.createdAt]));
    const live = await liveSessionCounts(prisma);
    return reply.send({ users: users.map((u) => portalUserRow(u, lastBy.get(u.id) ?? null, live.get(u.id) ?? 0)) });
  });

  app.post("/admin/portal-users", { ...gate, schema: SCHEMAS.create, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as { name: string; phone: string; role: PortalRole; password: string };
    const name = body.name.trim();
    const phone = normalizePhone(body.phone);
    if (!name) return reply.code(400).send({ error: "Give their name." });
    if (!phone) return reply.code(400).send({ error: "That isn't a Ghana phone number." });
    const problem = passwordProblem(body.password);
    if (problem) return reply.code(400).send({ error: problem });
    if (await prisma.portalUser.findUnique({ where: { phone } })) {
      return reply.code(409).send({ error: "A portal user already has that number.", code: "PORTAL_PHONE_TAKEN" });
    }
    const now = new Date();
    const user = await prisma.portalUser.create({
      data: { name, phone, role: body.role, passwordHash: await hashPassword(body.password), passwordSetAt: now, createdBy: request.user!.userId },
    });
    await recordActivity(prisma, request, { actor: request.user!.userId, action: "portal_user.create", target: user.id, reason: `${user.role} ${user.name}` });
    return reply.code(201).send({ user: portalUserRow(user) });
  });

  app.post("/admin/portal-users/:id/password", { ...gate, schema: SCHEMAS.password, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const { id } = request.params as { id: string };
    const { password: next } = request.body as { password: string };
    const problem = passwordProblem(next);
    if (problem) return reply.code(400).send({ error: problem });
    const existing = await prisma.portalUser.findUnique({ where: { id } });
    if (!existing) return reply.code(404).send({ error: "Portal user not found" });
    const now = new Date();
    const user = await prisma.portalUser.update({ where: { id }, data: { passwordHash: await hashPassword(next), passwordSetAt: now } });
    // A new password ends every session signed in with the old one.
    const ended = await revokeAllPortalSessions(prisma, id, now);
    await recordActivity(prisma, request, { actor: request.user!.userId, action: "portal_user.password", target: id, reason: `${user.name}: password set, ${ended} session(s) ended` });
    return reply.send({ user: portalUserRow(user) });
  });

  for (const action of ["disable", "enable"] as const) {
    app.post(`/admin/portal-users/:id/${action}`, { ...gate, schema: SCHEMAS.toggle, config: write }, async (request, reply) => {
      if (!(await requireAdmin(request, reply))) return;
      const { id } = request.params as { id: string };
      const existing = await prisma.portalUser.findUnique({ where: { id } });
      if (!existing) return reply.code(404).send({ error: "Portal user not found" });
      const now = new Date();
      const user = await prisma.portalUser.update({ where: { id }, data: { disabledAt: action === "disable" ? (existing.disabledAt ?? now) : null } });
      const ended = action === "disable" ? await revokeAllPortalSessions(prisma, id, now) : 0;
      await recordActivity(prisma, request, {
        actor: request.user!.userId,
        action: `portal_user.${action}`,
        target: id,
        reason: action === "disable" ? `${user.name}: turned off, ${ended} session(s) ended` : `${user.name}: turned on`,
      });
      return reply.send({ user: portalUserRow(user) });
    });
  }

  app.post("/admin/portal-users/:id/sign-out", { ...gate, schema: SCHEMAS.toggle, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const { id } = request.params as { id: string };
    const user = await prisma.portalUser.findUnique({ where: { id } });
    if (!user) return reply.code(404).send({ error: "Portal user not found" });
    const ended = await revokeAllPortalSessions(prisma, id);
    await recordActivity(prisma, request, { actor: request.user!.userId, action: "portal_user.sign_out", target: id, reason: `${user.name}: signed out everywhere, ${ended} session(s) ended` });
    return reply.send({ user: portalUserRow(user), ended });
  });

  /** "Sign out everywhere" for the admin's own account: every browser, this one too. */
  app.post("/admin/me/sign-out-everywhere", { ...gate, schema: SCHEMAS.mine, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const userId = request.user!.userId;
    const ended = await signOutEverywhere(prisma, userId);
    await recordActivity(prisma, request, { actor: userId, action: "admin.sign_out_everywhere", target: userId, reason: `${ended} session(s) ended` });
    return reply.send({ ended });
  });
}
