import type { PrismaClient } from "@prisma/client";
import { DEFAULT_LAUNCH_BONUS, bonusDay, type BonusTier, type LaunchBonusRules } from "@rida/shared";

/**
 * The December launch bonus settings (one DriverBonusSetting row, admin site
 * Payouts & commission → Bonus). Rules in @rida/shared driver/launchBonus.ts.
 * Off until an admin turns it on; turning it on for the first time makes that
 * Accra day the first one that counts, so nothing is paid for days before it.
 */

const SETTING_ID = "launch";
const CACHE_MS = 30_000;
let cached: { at: number; value: BonusSettings } | null = null;

export interface BonusSettings extends LaunchBonusRules {
  updatedAt: Date | null;
  updatedBy: string | null;
}

const dayString = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);
const dayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

function tiersOf(json: unknown): BonusTier[] {
  if (!Array.isArray(json)) return DEFAULT_LAUNCH_BONUS.tiers;
  const out = json
    .map((t) => ({ riders: Number((t as BonusTier).riders), pesewas: Number((t as BonusTier).pesewas) }))
    .filter((t) => Number.isInteger(t.riders) && Number.isInteger(t.pesewas));
  return out.length ? out.sort((a, b) => a.riders - b.riders) : DEFAULT_LAUNCH_BONUS.tiers;
}

/** The bonus settings in force (the saved row, or the defaults: off). Cached briefly. */
export async function getBonusSettings(prisma: Pick<PrismaClient, "driverBonusSetting">): Promise<BonusSettings> {
  if (cached && Date.now() - cached.at < CACHE_MS && process.env.NODE_ENV !== "test") return cached.value;
  const row = await prisma.driverBonusSetting.findUnique({ where: { id: SETTING_ID } });
  const value: BonusSettings = row
    ? {
        enabled: row.enabled,
        tiers: tiersOf(row.tiers),
        startsOn: dayString(row.startsOn),
        endsOn: dayString(row.endsOn) ?? DEFAULT_LAUNCH_BONUS.endsOn,
        minTripMeters: row.minTripMeters,
        maxPerRiderPerDay: row.maxPerRiderPerDay,
        updatedAt: row.updatedAt,
        updatedBy: row.updatedBy,
      }
    : { ...DEFAULT_LAUNCH_BONUS, updatedAt: null, updatedBy: null };
  cached = { at: Date.now(), value };
  return value;
}

export function clearBonusSettingsCache(): void {
  cached = null;
}

/**
 * Saves the settings with one audit row saying what changed. Turned on with
 * no first day yet: the first day is today (Accra). Extending the last day
 * makes the days after the old end count; drivers see the new date at once.
 */
export async function saveBonusSettings(
  prisma: PrismaClient,
  input: Omit<LaunchBonusRules, "startsOn"> & { startsOn?: string | null },
  adminId: string,
  now: Date = new Date(),
): Promise<BonusSettings> {
  const before = await getBonusSettings(prisma);
  const startsOn = input.startsOn !== undefined ? input.startsOn : before.startsOn ?? (input.enabled ? bonusDay(now) : null);
  const tiersText = (t: readonly BonusTier[]) => t.map((x) => `${x.riders}→${x.pesewas}`).join(", ");
  const changes = [
    before.enabled !== input.enabled ? (input.enabled ? "turned on" : "turned off") : null,
    tiersText(before.tiers) !== tiersText(input.tiers) ? `tiers ${tiersText(before.tiers)} → ${tiersText(input.tiers)}` : null,
    before.startsOn !== startsOn ? `first day ${before.startsOn ?? "none"} → ${startsOn ?? "none"}` : null,
    before.endsOn !== input.endsOn ? `last day ${before.endsOn} → ${input.endsOn}` : null,
    before.minTripMeters !== input.minTripMeters ? `shortest trip ${before.minTripMeters} m → ${input.minTripMeters} m` : null,
    before.maxPerRiderPerDay !== input.maxPerRiderPerDay ? `same rider ${before.maxPerRiderPerDay} → ${input.maxPerRiderPerDay} a day` : null,
  ].filter(Boolean);
  const data = {
    enabled: input.enabled,
    tiers: input.tiers.map((t) => ({ riders: t.riders, pesewas: t.pesewas })),
    startsOn: startsOn ? dayDate(startsOn) : null,
    endsOn: dayDate(input.endsOn),
    minTripMeters: input.minTripMeters,
    maxPerRiderPerDay: input.maxPerRiderPerDay,
    updatedBy: adminId,
  };
  await prisma.$transaction([
    prisma.driverBonusSetting.upsert({ where: { id: SETTING_ID }, create: { id: SETTING_ID, ...data }, update: data }),
    prisma.adminAuditLog.create({
      data: { actor: adminId, action: "bonus.update", target: SETTING_ID, reason: (changes.length ? changes.join("; ") : "no change").slice(0, 1000) },
    }),
  ]);
  clearBonusSettingsCache();
  return getBonusSettings(prisma);
}
