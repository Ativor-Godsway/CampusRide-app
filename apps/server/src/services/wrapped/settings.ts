import type { PrismaClient } from "@prisma/client";
import { WRAPPED_DEFAULT_TITLE, WRAPPED_PERIOD_START, wrappedSettingsProblem, type WrappedSettingsView } from "@rida/shared";

/**
 * The Wrapped setting (admin Settings → Wrapped): on/off, the period's end,
 * the title. One row, id "wrapped"; no row = off. Every change is written to
 * AdminAuditLog ("wrapped.settings") in the same transaction, and clears the
 * stories cached from the old setting (services/wrapped/story.ts).
 */

const ROW_ID = "wrapped";
const CACHE_MS = 10_000;

export interface StoredWrapped {
  enabled: boolean;
  periodEnd: Date | null;
  title: string;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const NEVER_SET: StoredWrapped = { enabled: false, periodEnd: null, title: WRAPPED_DEFAULT_TITLE, updatedAt: null, updatedBy: null };

let cached: { value: StoredWrapped; readAt: number } | null = null;
const listeners = new Set<() => void>();

/** Called on every change (the story caches empty themselves). */
export function onWrappedSettingChange(listener: () => void): void {
  listeners.add(listener);
}

export function clearWrappedSettingCache(): void {
  cached = null;
}

export async function readWrappedSetting(prisma: PrismaClient): Promise<StoredWrapped> {
  if (cached && Date.now() - cached.readAt < CACHE_MS) return cached.value;
  const row = await prisma.wrappedSetting.findUnique({ where: { id: ROW_ID } });
  const value: StoredWrapped = row
    ? { enabled: row.enabled, periodEnd: row.periodEnd, title: row.title, updatedAt: row.updatedAt, updatedBy: row.updatedBy }
    : NEVER_SET;
  cached = { value, readAt: Date.now() };
  return value;
}

/** The period now: from the launch to the set end, or to `now` (whichever is first). */
export function wrappedPeriod(setting: StoredWrapped, now = new Date()): { start: Date; end: Date } {
  const start = new Date(WRAPPED_PERIOD_START);
  const end = setting.periodEnd && setting.periodEnd < now ? setting.periodEnd : now;
  return { start, end };
}

export class WrappedSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WrappedSettingError";
  }
}

function describe(s: { enabled: boolean; periodEnd: Date | null; title: string }): string {
  return `${s.enabled ? "on" : "off"}, "${s.title}", until ${s.periodEnd ? s.periodEnd.toISOString() : "now"}`;
}

export async function setWrappedSetting(
  prisma: PrismaClient,
  actor: string,
  input: { enabled: boolean; periodEnd: string | null; title: string },
): Promise<StoredWrapped> {
  const problem = wrappedSettingsProblem(input);
  if (problem) throw new WrappedSettingError(problem);
  const data = { enabled: input.enabled, periodEnd: input.periodEnd ? new Date(input.periodEnd) : null, title: input.title.trim() };

  clearWrappedSettingCache();
  const before = await readWrappedSetting(prisma);
  await prisma.$transaction([
    prisma.wrappedSetting.upsert({
      where: { id: ROW_ID },
      create: { id: ROW_ID, ...data, updatedBy: actor },
      update: { ...data, updatedBy: actor },
    }),
    prisma.adminAuditLog.create({
      data: { actor, action: "wrapped.settings", target: ROW_ID, reason: `${describe(before)} -> ${describe(data)}` },
    }),
  ]);
  clearWrappedSettingCache();
  for (const listener of listeners) listener();
  return readWrappedSetting(prisma);
}

/** For the admin site. */
export async function wrappedSettingsView(prisma: PrismaClient): Promise<WrappedSettingsView> {
  const s = await readWrappedSetting(prisma);
  const updatedBy = s.updatedBy
    ? await prisma.user.findUnique({ where: { id: s.updatedBy }, select: { id: true, name: true } })
    : null;
  return {
    enabled: s.enabled,
    periodEnd: s.periodEnd?.toISOString() ?? null,
    title: s.title,
    updatedAt: s.updatedAt?.toISOString() ?? null,
    updatedBy,
  };
}
