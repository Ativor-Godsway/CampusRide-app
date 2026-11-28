import { randomBytes } from "node:crypto";
import type { PortalRole, PrismaClient } from "@prisma/client";
import { config } from "../../config";
import { sha256 } from "../auth/hash";

/**
 * Sessions for portal users (services/auth/password.ts signs them in).
 *
 * The browser holds an opaque random token, "crp_" + 64 hex characters;
 * only its SHA-256 is stored. Unlike an admin's JWT it is checked against
 * the database on every request, so signing out, "Sign out everywhere", a
 * password reset or turning the account off ends it at once.
 *
 * A session lasts config.portalSession.days (30) from its last use: every
 * request moves `expiresAt` that far ahead again (written at most once an
 * hour, so a busy page doesn't write on every request). Unused that long, it
 * ends.
 */

export const PORTAL_TOKEN_PREFIX = "crp_";
const MINUTE_MS = 60_000;

export interface PortalCaller {
  sessionId: string;
  userId: string;
  role: PortalRole;
  name: string;
}

export type PortalSessionRefusal = "unknown" | "revoked" | "expired" | "disabled";

export function isPortalToken(token: string): boolean {
  return token.startsWith(PORTAL_TOKEN_PREFIX) && /^crp_[0-9a-f]{64}$/.test(token);
}

function lifetimeMs(): number {
  return config.portalSession.days * 24 * 60 * MINUTE_MS;
}

/** A session's end is moved ahead at most this often. */
const RENEW_EVERY_MS = 60 * MINUTE_MS;

export async function createPortalSession(
  prisma: PrismaClient,
  userId: string,
  meta: { ip: string | null; userAgent: string | null },
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date; days: number }> {
  const token = `${PORTAL_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
  const expiresAt = new Date(now.getTime() + lifetimeMs());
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
  return { token, expiresAt, days: config.portalSession.days };
}

/**
 * The caller behind a portal token, or why not, and this use renews it. A
 * session found past its end is revoked on the spot, so it can never come back.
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
  const ended: PortalSessionRefusal | null = session.user.disabledAt ? "disabled" : now.getTime() >= session.expiresAt.getTime() ? "expired" : null;
  if (ended) {
    await prisma.portalSession.update({ where: { id: session.id }, data: { revokedAt: now } });
    return { ok: false, reason: ended, userId: session.user.id };
  }
  // Used now: another full lifetime from here.
  if (now.getTime() - session.lastActiveAt.getTime() >= RENEW_EVERY_MS) await touchPortalSession(prisma, session.id, now);
  return { ok: true, caller: { sessionId: session.id, userId: session.user.id, role: session.user.role, name: session.user.name } };
}

/** The session was used: it lasts another full lifetime from now. */
export async function touchPortalSession(prisma: PrismaClient, sessionId: string, now: Date = new Date()): Promise<void> {
  await prisma.portalSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { lastActiveAt: now, expiresAt: new Date(now.getTime() + lifetimeMs()) } });
}

export async function revokePortalSession(prisma: PrismaClient, sessionId: string, now: Date = new Date()): Promise<void> {
  await prisma.portalSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: now } });
}

/** Ends every session of a portal user (password reset, turned off, "Sign out everywhere"). */
export async function revokeAllPortalSessions(prisma: PrismaClient, userId: string, now: Date = new Date()): Promise<number> {
  const result = await prisma.portalSession.updateMany({ where: { portalUserId: userId, revokedAt: null }, data: { revokedAt: now } });
  return result.count;
}

/** How many sessions of each portal user are live now (signed in on that many browsers). */
export async function liveSessionCounts(prisma: PrismaClient, now: Date = new Date()): Promise<Map<string, number>> {
  const rows = await prisma.portalSession.groupBy({ by: ["portalUserId"], where: { revokedAt: null, expiresAt: { gt: now } }, _count: { _all: true } });
  return new Map(rows.map((r) => [r.portalUserId, r._count._all]));
}
