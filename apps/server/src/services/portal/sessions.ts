import { randomBytes } from "node:crypto";
import type { PortalRole, PrismaClient } from "@prisma/client";
import { config } from "../../config";
import { sha256 } from "../auth/hash";

/**
 * Sessions for portal users (services/auth/password.ts signs them in).
 *
 * The browser holds an opaque random token, "crp_" + 64 hex characters;
 * only its SHA-256 is stored. Unlike an admin's JWT it is checked against
 * the database on every request, so signing out, a password reset or
 * disabling the account ends it at once.
 *
 * A session ends:
 *   - after config.portalSession.idleMinutes without activity. Only the
 *     site's "still here" call (POST /portal/auth/keepalive, sent while
 *     someone clicks or types) and page views count as activity, so a
 *     screen left open on the auto-refreshing requests feed still ends;
 *   - config.portalSession.maxHours after signing in, whatever happens;
 *   - when revoked (sign-out, password reset, account disabled).
 */

export const PORTAL_TOKEN_PREFIX = "crp_";
const MINUTE_MS = 60_000;

export interface PortalCaller {
  sessionId: string;
  userId: string;
  role: PortalRole;
  name: string;
}

export type PortalSessionRefusal = "unknown" | "revoked" | "idle" | "max_length" | "disabled";

export function isPortalToken(token: string): boolean {
  return token.startsWith(PORTAL_TOKEN_PREFIX) && /^crp_[0-9a-f]{64}$/.test(token);
}

function idleMs(): number {
  return config.portalSession.idleMinutes * MINUTE_MS;
}

export async function createPortalSession(
  prisma: PrismaClient,
  userId: string,
  meta: { ip: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date; idleMinutes: number }> {
  const token = `${PORTAL_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
  const expiresAt = new Date(now.getTime() + config.portalSession.maxHours * 60 * MINUTE_MS);
  await prisma.portalSession.create({
    data: {
      portalUserId: userId,
      tokenHash: sha256(token),
      createdAt: now,
      lastActiveAt: now,
      expiresAt,
      ip: meta.ip?.slice(0, 64) ?? null,
      userAgent: meta.userAgent?.slice(0, 512) ?? null,
    },
  });
  return { token, expiresAt, idleMinutes: config.portalSession.idleMinutes };
}

/**
 * The caller behind a portal token, or why not. A session found idle or
 * past its end is revoked on the spot, so it can never come back.
 */
export async function checkPortalSession(
  prisma: PrismaClient,
  token: string,
  now: Date = new Date(),
): Promise<{ ok: true; caller: PortalCaller } | { ok: false; reason: PortalSessionRefusal; userId?: string }> {
  if (!isPortalToken(token)) return { ok: false, reason: "unknown" };
  const session = await prisma.portalSession.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { select: { id: true, role: true, name: true, disabledAt: true } } },
  });
  if (!session) return { ok: false, reason: "unknown" };
  if (session.revokedAt) return { ok: false, reason: "revoked", userId: session.user.id };
  const ended: PortalSessionRefusal | null = session.user.disabledAt
    ? "disabled"
    : now.getTime() >= session.expiresAt.getTime()
      ? "max_length"
      : now.getTime() - session.lastActiveAt.getTime() >= idleMs()
        ? "idle"
        : null;
  if (ended) {
    await prisma.portalSession.update({ where: { id: session.id }, data: { revokedAt: now } });
    return { ok: false, reason: ended, userId: session.user.id };
  }
  return { ok: true, caller: { sessionId: session.id, userId: session.user.id, role: session.user.role, name: session.user.name } };
}

/** Someone is using the site: the idle clock starts again. */
export async function touchPortalSession(prisma: PrismaClient, sessionId: string, now: Date = new Date()): Promise<void> {
  await prisma.portalSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { lastActiveAt: now } });
}

export async function revokePortalSession(prisma: PrismaClient, sessionId: string, now: Date = new Date()): Promise<void> {
  await prisma.portalSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: now } });
}

/** Ends every session of a portal user (password reset, disabled). */
export async function revokeAllPortalSessions(prisma: PrismaClient, userId: string, now: Date = new Date()): Promise<number> {
  const result = await prisma.portalSession.updateMany({ where: { portalUserId: userId, revokedAt: null }, data: { revokedAt: now } });
  return result.count;
}
