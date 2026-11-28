import type { FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { plainIp } from "../../lib/security";

/**
 * The activity log (admin site → Activity log): who did what, when, from
 * which IP and device. Written to AdminAuditLog, beside the admin actions
 * and admin sign-ins already there, so one list covers everyone:
 *
 *   portal.login.success / portal.login.failure (reason)   portal user sign-ins
 *   portal.logout, portal.session.ended (reason)
 *   admin.logout
 *   page.view          target: the page path
 *   file.open / file.download   target: the FinanceFile id, reason: its name
 *   finance.entry.create, finance.account.create, finance.alerts.update
 *   portal_user.create / .password / .disable / .enable / .sign_out   target: the PortalUser id
 *   admin.sign_out_everywhere   an admin ended every session of their own account
 *   admin.request      any other change an admin made: reason "POST /admin/…"
 *
 * `actor` is a User.id (admins) or a PortalUser.id; the log outlives both.
 * Writing never breaks the request that is being recorded.
 */

export const ACTIVITY_KINDS = {
  logins: ["admin.login.", "portal.login.", "admin.logout", "portal.logout", "portal.session.", "admin.sign_out_everywhere"],
  pages: ["page.view"],
  files: ["file."],
  finance: ["finance."],
  users: ["portal_user."],
  actions: ["admin.request"],
} as const;

export type ActivityKind = keyof typeof ACTIVITY_KINDS;

export interface ActivityEvent {
  actor: string;
  action: string;
  target: string;
  reason?: string | null;
}

function device(request: FastifyRequest): string | null {
  const ua = request.headers["user-agent"];
  return typeof ua === "string" ? ua.slice(0, 512) : null;
}

export async function recordActivity(prisma: PrismaClient, request: FastifyRequest, event: ActivityEvent): Promise<void> {
  try {
    await prisma.adminAuditLog.create({
      data: {
        actor: event.actor.slice(0, 64),
        action: event.action.slice(0, 64),
        target: event.target.slice(0, 200),
        reason: event.reason ? event.reason.slice(0, 500) : null,
        ip: plainIp(request.ip).slice(0, 64),
        userAgent: device(request),
      },
    });
  } catch (err) {
    request.log.error({ err, event: "activity_log_failed", action: event.action }, "Could not write an activity log row");
  }
}
