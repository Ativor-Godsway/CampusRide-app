import type { FinanceCategory, FinanceEntryType } from "@prisma/client";

/**
 * The finance books, worked out from the entries (pure: tested with plain
 * objects). Entries are taken in submission order (`seq`), which never
 * changes because entries are locked once submitted.
 *
 * Each entry moves money on one or two accounts (its "effects"):
 *   OPENING   +amount on its account (the starting balance)
 *   IN        +amount          OUT  −amount
 *   TRANSFER  −amount on "from", +amount on "to"
 *   CORRECTION  the change it makes to the entry it fixes (corrected amount
 *             − the amount in force before it), applied the way that entry
 *             moved money: more out for an OUT, more in for an IN, both
 *             sides for a TRANSFER.
 *
 * The books' balance of an account after an entry ("expected") is the sum
 * of every effect on it so far. With each entry the finance person types
 * the balance the account really shows and uploads a screenshot of it;
 * typed − expected is the difference: below zero money is missing, above
 * zero there is extra.
 *
 * A difference is a flag that can't be dismissed. It is cleared only by a
 * later CORRECTION on the same account whose own balance check comes out
 * exact: at that moment the books and the real balance agree again, so every
 * earlier difference on that account has been explained. Until then it is
 * "open" and shows in red on the entry, the totals and the admin's Finance tab.
 */

export interface LedgerEntry {
  id: string;
  seq: number;
  type: FinanceEntryType;
  accountId: string;
  toAccountId: string | null;
  amountPesewas: number;
  category: FinanceCategory;
  occurredAt: Date;
  correctsId: string | null;
  correctionDeltaPesewas: number | null;
}

export interface LedgerCheck {
  entryId: string;
  accountId: string;
  typedPesewas: number;
  expectedPesewas: number;
  diffPesewas: number;
}

export interface Effect {
  accountId: string;
  pesewas: number;
}

/** Categories each kind of entry may use. */
export const IN_CATEGORIES: readonly FinanceCategory[] = ["INVESTMENT", "COMMISSION", "OTHER"];
export const OUT_CATEGORIES: readonly FinanceCategory[] = ["DRIVER_BONUS", "DRIVER_TOP_UPS", "MARKETING", "REGISTRATION_LEGAL", "SERVERS_APPS", "TRANSPORT", "OTHER"];

export const CATEGORY_LABELS: Record<FinanceCategory, string> = {
  DRIVER_TOP_UPS: "Driver top-ups",
  DRIVER_BONUS: "Driver launch bonus",
  MARKETING: "Marketing",
  REGISTRATION_LEGAL: "Registration & legal",
  SERVERS_APPS: "Servers & apps",
  TRANSPORT: "Transport",
  OTHER: "Other",
  INVESTMENT: "Investor payment",
  COMMISSION: "Commission",
  TRANSFER: "Transfer",
  OPENING: "Opening balance",
};

/** How an entry of this type moves money, for `amount` pesewas. */
function moves(type: Exclude<FinanceEntryType, "CORRECTION">, accountId: string, toAccountId: string | null, amount: number): Effect[] {
  switch (type) {
    case "OPENING":
    case "IN":
      return [{ accountId, pesewas: amount }];
    case "OUT":
      return [{ accountId, pesewas: -amount }];
    case "TRANSFER":
      return [
        { accountId, pesewas: -amount },
        { accountId: toAccountId!, pesewas: amount },
      ];
  }
}

/** What an entry does to each account it touches (a correction: its change, possibly 0). */
export function effectsOf(entry: LedgerEntry, byId: ReadonlyMap<string, LedgerEntry>): Effect[] {
  if (entry.type !== "CORRECTION") return moves(entry.type, entry.accountId, entry.toAccountId, entry.amountPesewas);
  const original = entry.correctsId ? byId.get(entry.correctsId) : undefined;
  if (!original || original.type === "CORRECTION") return [];
  return moves(original.type, original.accountId, original.toAccountId, entry.correctionDeltaPesewas ?? 0);
}

/** The accounts an entry needs a typed balance for. */
export function accountsTouched(entry: LedgerEntry, byId: ReadonlyMap<string, LedgerEntry>): string[] {
  return effectsOf(entry, byId).map((e) => e.accountId);
}

/** An original entry's amount now: as submitted, then as each correction of it set it. */
export function amountInForce(originalId: string, entries: readonly LedgerEntry[]): number | null {
  const original = entries.find((e) => e.id === originalId);
  if (!original) return null;
  let amount = original.amountPesewas;
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (e.type === "CORRECTION" && e.correctsId === originalId) amount += e.correctionDeltaPesewas ?? 0;
  }
  return amount;
}

/** The books' balance of every account after all of `entries`. */
export function ledgerBalances(entries: readonly LedgerEntry[]): Map<string, number> {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const out = new Map<string, number>();
  for (const e of [...entries].sort((a, b) => a.seq - b.seq)) {
    for (const fx of effectsOf(e, byId)) out.set(fx.accountId, (out.get(fx.accountId) ?? 0) + fx.pesewas);
  }
  return out;
}

export type FlagStatus = "ok" | "open" | "cleared";

export interface CheckStatus {
  entryId: string;
  accountId: string;
  diffPesewas: number;
  status: FlagStatus;
  /** The correction that cleared it. */
  clearedByEntryId: string | null;
}

/** Every balance check's flag: exact, still open, or cleared by a later exact correction on that account. */
export function flagStatuses(entries: readonly LedgerEntry[], checks: readonly LedgerCheck[]): Map<string, CheckStatus> {
  const seqOf = new Map(entries.map((e) => [e.id, e.seq]));
  const typeOf = new Map(entries.map((e) => [e.id, e.type]));
  const ordered = [...checks].sort((a, b) => (seqOf.get(a.entryId) ?? 0) - (seqOf.get(b.entryId) ?? 0));
  const statuses = new Map<string, CheckStatus>();
  const open = new Map<string, CheckStatus[]>();
  for (const c of ordered) {
    const s: CheckStatus = { entryId: c.entryId, accountId: c.accountId, diffPesewas: c.diffPesewas, status: c.diffPesewas === 0 ? "ok" : "open", clearedByEntryId: null };
    if (typeOf.get(c.entryId) === "CORRECTION" && c.diffPesewas === 0) {
      for (const earlier of open.get(c.accountId) ?? []) {
        earlier.status = "cleared";
        earlier.clearedByEntryId = c.entryId;
      }
      open.set(c.accountId, []);
    }
    if (s.status === "open") open.set(c.accountId, [...(open.get(c.accountId) ?? []), s]);
    statuses.set(checkKey(c.entryId, c.accountId), s);
  }
  return statuses;
}

export function checkKey(entryId: string, accountId: string): string {
  return `${entryId}:${accountId}`;
}

/** "GH₵100 missing", "GH₵2.50 extra", or null when exact. */
export function differenceWords(diffPesewas: number): string | null {
  if (diffPesewas === 0) return null;
  return `${cedisText(Math.abs(diffPesewas))} ${diffPesewas < 0 ? "missing" : "extra"}`;
}

/** "GH₵4,800", "GH₵2.50" (symbol), or with `ascii` "GHS 4,800" for a text message. */
export function cedisText(pesewas: number, ascii = false): string {
  const negative = pesewas < 0;
  const abs = Math.abs(pesewas);
  const whole = Math.floor(abs / 100).toLocaleString("en-GB");
  const p = abs % 100;
  const amount = p ? `${whole}.${String(p).padStart(2, "0")}` : whole;
  return `${negative ? (ascii ? "-" : "−") : ""}${ascii ? "GHS " : "GH₵"}${amount}`;
}

export interface RangeTotals {
  inPesewas: number;
  outPesewas: number;
  transferredPesewas: number;
  /** Money out by category (corrections count in the corrected entry's category). */
  outByCategory: Array<{ category: FinanceCategory; label: string; pesewas: number }>;
  inByCategory: Array<{ category: FinanceCategory; label: string; pesewas: number }>;
  entries: number;
}

/**
 * Money in, money out and transfers for entries dated in [from, to) (all
 * time when null). Opening balances are not money in. A correction counts on
 * its own date, as the change it made, in the corrected entry's type and
 * category.
 */
export function rangeTotals(entries: readonly LedgerEntry[], from: Date | null, to: Date | null): RangeTotals {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const inside = (d: Date) => (!from || d >= from) && (!to || d < to);
  const outBy = new Map<FinanceCategory, number>();
  const inBy = new Map<FinanceCategory, number>();
  let inP = 0;
  let outP = 0;
  let transferred = 0;
  let count = 0;
  for (const e of entries) {
    if (!inside(e.occurredAt)) continue;
    count += 1;
    const base = e.type === "CORRECTION" ? byId.get(e.correctsId ?? "") : e;
    if (!base || base.type === "CORRECTION") continue;
    const amount = e.type === "CORRECTION" ? (e.correctionDeltaPesewas ?? 0) : e.amountPesewas;
    if (base.type === "IN") {
      inP += amount;
      inBy.set(base.category, (inBy.get(base.category) ?? 0) + amount);
    } else if (base.type === "OUT") {
      outP += amount;
      outBy.set(base.category, (outBy.get(base.category) ?? 0) + amount);
    } else if (base.type === "TRANSFER") {
      transferred += amount;
    }
  }
  const list = (m: Map<FinanceCategory, number>) =>
    [...m.entries()].filter(([, p]) => p !== 0).map(([category, pesewas]) => ({ category, label: CATEGORY_LABELS[category], pesewas })).sort((a, b) => b.pesewas - a.pesewas);
  return { inPesewas: inP, outPesewas: outP, transferredPesewas: transferred, outByCategory: list(outBy), inByCategory: list(inBy), entries: count };
}
