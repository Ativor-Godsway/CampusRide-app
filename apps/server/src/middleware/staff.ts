import type { FastifyReply, FastifyRequest, onRequestHookHandler } from "fastify";
import type { PortalRole } from "@prisma/client";
import { prisma } from "../db/prisma";
import { refuse, requireAdmin, requireAuth } from "./auth";
import { checkPortalSession, isPortalToken } from "../services/portal/sessions";
import { recordActivity } from "../services/activity/log";

/**
 * The gate for routes that admins AND portal users (the finance person, the
 * investor) use: the finance pages, the investor's requests feed and
 * analytics, the activity log's page views.
 *
 *   app.get("/finance/summary", { onRequest: staffOnly(["ADMIN", "FINANCE", "INVESTOR"]) }, …)
 *
 * requireStaff identifies the caller from `Authorization: Bearer …`:
 *   - a portal token ("crp_…"): a live portal session (services/portal/sessions.ts);
 *   - anything else: an admin's access token, exactly as requireAuth +
 *     requireAdmin check it (role ADMIN in the database, on the allowlist).
 * A rider's or driver's token gets 403, as on every admin route; no token,
 * a bad one, or an ended session gets 401.
 *
 * Then the route's roles decide: a portal user whose role isn't listed gets
 * 403. Roles are always enforced here, on the server; the site only hides
 * pages a role can't open.
 */

export type StaffRole = "ADMIN" | PortalRole;

export interface StaffCaller {
  kind: "admin" | "portal";
  /** User.id (admin) or PortalUser.id. */
  id: string;
  role: StaffRole;
  /** The portal session (portal users only). */
  sessionId?: string;
}

declare module "fastify" {
  interface FastifyRequest {
    staff?: StaffCaller;
  }
}

export const PORTAL_SESSION_ENDED = "PORTAL_SESSION_ENDED";

export async function requireStaff(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (token.startsWith("crp_")) {
    const result = isPortalToken(token) ? await checkPortalSession(prisma, token) : ({ ok: false, reason: "unknown" } as const);
    if (!result.ok) {
      // An unknown token counts toward the IP backstop like any junk token,
      // and says the session is over, so the site signs out instead of retrying.
      if (result.reason === "unknown") return refuse(request, reply, "Your session has ended. Please sign in again.", true, { code: PORTAL_SESSION_ENDED, reason: "unknown" });
      if (result.userId && result.reason !== "revoked") {
        await recordActivity(prisma, request, { actor: result.userId, action: "portal.session.ended", target: result.userId, reason: result.reason });
      }
      return void reply.code(401).send({ error: "Your session has ended. Please sign in again.", code: PORTAL_SESSION_ENDED, reason: result.reason });
    }
    request.staff = { kind: "portal", id: result.caller.userId, role: result.caller.role, sessionId: result.caller.sessionId };
    return;
  }
  await requireAuth(request, reply);
  if (reply.sent || !request.user) return;
  if (!(await requireAdmin(request, reply))) return;
  request.staff = { kind: "admin", id: request.user.userId, role: "ADMIN" };
}

/** requireStaff, then refuse (403) anyone whose role isn't in `roles`. */
export function staffOnly(roles: readonly StaffRole[]): onRequestHookHandler[] {
  const roleGate: onRequestHookHandler = async (request, reply) => {
    if (!request.staff || !roles.includes(request.staff.role)) {
      return reply.code(403).send({ error: "Your account can't open this", code: "ROLE_NOT_ALLOWED" });
    }
  };
  return [requireStaff as onRequestHookHandler, roleGate];
}

/** The name to show for a staff caller (an admin's account name, a portal user's name). */
export async function staffName(caller: StaffCaller): Promise<string> {
  if (caller.kind === "admin") {
    const user = await prisma.user.findUnique({ where: { id: caller.id }, select: { name: true } });
    return user?.name ?? "Admin";
  }
  const user = await prisma.portalUser.findUnique({ where: { id: caller.id }, select: { name: true } });
  return user?.name ?? "Portal user";
}
