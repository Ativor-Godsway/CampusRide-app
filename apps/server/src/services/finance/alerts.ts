import type { PrismaClient } from "@prisma/client";
import { config } from "../../config";
import { adminPhoneAllowed } from "../auth/adminAccess";
import { sendSms } from "../sms/sendSms";
import { maskPhone } from "../../lib/redact";
import { CATEGORY_LABELS, cedisText, differenceWords } from "./ledger";
import type { EntryView } from "./entries";
import { logger } from "../../lib/logger";

/**
 * The text message sent when a finance entry is submitted, to the admins
 * and every active investor (Settings → Finance alerts decides who):
 *
 *   CampusRide: GHS 200 out - Driver top-ups. Operations float balance GHS 4,800. Details: https://…/finance?entry=…
 *   CampusRide MISMATCH: GHS 200 out - Driver top-ups. Operations float balance GHS 4,700 (GHS 100 missing). Details: …
 *
 * "GHS", not "GH₵": the cedi sign isn't in the plain SMS alphabet, and one
 * character outside it makes every part of the text cost double (or arrive
 * garbled on some networks).
 */

export interface AlertSettings {
  admins: boolean;
  investors: boolean;
  extraPhones: string[];
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = { admins: true, investors: true, extraPhones: [] };

export async function getAlertSettings(prisma: PrismaClient): Promise<AlertSettings & { updatedAt: Date | null; updatedBy: string | null }> {
  const row = await prisma.financeAlertSetting.findUnique({ where: { id: "finance-alerts" } });
  return row
    ? { admins: row.admins, investors: row.investors, extraPhones: row.extraPhones, updatedAt: row.updatedAt, updatedBy: row.updatedBy }
    : { ...DEFAULT_ALERT_SETTINGS, updatedAt: null, updatedBy: null };
}

export interface AlertRecipient {
  phone: string;
  /** Who it is, for Settings: "Admin: Ama", "Investor: Isaac", "Extra number". */
  label: string;
}

/** Everyone who would get the text now, each number once. */
export async function alertRecipients(prisma: PrismaClient, settings?: AlertSettings): Promise<AlertRecipient[]> {
  const s = settings ?? (await getAlertSettings(prisma));
  const out = new Map<string, AlertRecipient>();
  if (s.admins) {
    const admins = await prisma.user.findMany({ where: { role: "ADMIN", deletedAt: null }, select: { phone: true, name: true } });
    for (const a of admins) if (adminPhoneAllowed(a.phone) && a.phone.startsWith("+233")) out.set(a.phone, { phone: a.phone, label: `Admin: ${a.name}` });
  }
  if (s.investors) {
    const investors = await prisma.portalUser.findMany({ where: { role: "INVESTOR", disabledAt: null }, select: { phone: true, name: true } });
    for (const i of investors) if (!out.has(i.phone)) out.set(i.phone, { phone: i.phone, label: `Investor: ${i.name}` });
  }
  for (const p of s.extraPhones) if (!out.has(p)) out.set(p, { phone: p, label: "Extra number" });
  return [...out.values()];
}

/** The alert's words for one entry. */
export function alertText(entry: EntryView, siteUrl: string = config.portalSiteUrl): string {
  const money = (p: number) => cedisText(p, true);
  const flagged = entry.checks.filter((c) => c.diffPesewas !== 0);
  const balances = entry.checks
    .map((c) => `${c.accountName} balance ${money(c.typedPesewas)}${c.diffPesewas !== 0 ? ` (${differenceWords(c.diffPesewas)!.replace("GH₵", "GHS ")})` : ""}`)
    .join(", ");
  let what: string;
  switch (entry.type) {
    case "OPENING":
      what = `${entry.account.name} opened with ${money(entry.amountPesewas)}`;
      break;
    case "IN":
      what = `${money(entry.amountPesewas)} in - ${CATEGORY_LABELS[entry.category]}`;
      break;
    case "OUT":
      what = `${money(entry.amountPesewas)} out - ${CATEGORY_LABELS[entry.category]}`;
      break;
    case "TRANSFER":
      what = `${money(entry.amountPesewas)} transfer ${entry.account.name} -> ${entry.toAccount?.name ?? "?"}`;
      break;
    case "CORRECTION": {
      const before = entry.amountPesewas - (entry.correctionDeltaPesewas ?? 0);
      what = `Correction to entry #${entry.corrects?.seq ?? "?"} (${CATEGORY_LABELS[entry.category]}): ${money(before)} -> ${money(entry.amountPesewas)}`;
      break;
    }
  }
  const head = flagged.length ? "CampusRide MISMATCH" : "CampusRide";
  return `${head}: ${what}. ${balances}. Details: ${siteUrl}/finance?entry=${entry.id}`;
}

/** Sends the alert to everyone it should go to. Never throws; resolves to how many were sent. */
export async function sendEntryAlert(prisma: PrismaClient, entry: EntryView): Promise<{ sent: number; failed: number; recipients: number }> {
  try {
    const recipients = await alertRecipients(prisma);
    const text = alertText(entry);
    let sent = 0;
    let failed = 0;
    for (const r of recipients) {
      const result = await sendSms(r.phone, text).catch(() => ({ success: false }));
      if (result.success) sent += 1;
      else {
        failed += 1;
        logger.warn("Finance alert SMS not sent", { event: "finance_alert_not_sent", to: maskPhone(r.phone), entrySeq: entry.seq });
      }
    }
    return { sent, failed, recipients: recipients.length };
  } catch (err) {
    logger.error("Finance alert failed", { err, event: "finance_alert_failed", entrySeq: entry.seq });
    return { sent: 0, failed: 0, recipients: 0 };
  }
}
