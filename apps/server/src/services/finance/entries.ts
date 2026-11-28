import type { FinanceCategory, FinanceEntryType, FinanceMethod, Prisma, PrismaClient } from "@prisma/client";
import {
  CATEGORY_LABELS,
  IN_CATEGORIES,
  OUT_CATEGORIES,
  accountsTouched,
  amountInForce,
  checkKey,
  effectsOf,
  flagStatuses,
  ledgerBalances,
  type LedgerCheck,
  type LedgerEntry,
} from "./ledger";
import { FILE_META_SELECT, fileMeta } from "./files";

/**
 * Submitting finance entries, and reading the books back.
 *
 * Submitting runs in one transaction under an advisory lock, so two entries
 * submitted at the same moment are checked one after the other: each one's
 * expected balance includes the other. Once written, nothing here or
 * anywhere else changes an entry (the database refuses it too).
 */

/** GH₵1,000,000: far above anything real, low enough to catch a slip of the keyboard. */
export const MAX_AMOUNT_PESEWAS = 100_000_000;
const EARLIEST = new Date("2026-01-01T00:00:00Z");
const DAY_MS = 24 * 60 * 60_000;

export class FinanceEntryError extends Error {
  constructor(message: string, readonly status = 400, readonly code: string | null = null) {
    super(message);
  }
}

export interface BalanceInput {
  accountId: string;
  balancePesewas: number;
  screenshotFileId: string;
}

export interface EntryInput {
  type: FinanceEntryType;
  accountId: string;
  toAccountId?: string | null;
  /** OPENING: the opening balance. CORRECTION: the right amount for the corrected entry. */
  amountPesewas: number;
  occurredAt: string;
  category?: FinanceCategory | null;
  description?: string | null;
  counterparty?: string | null;
  method?: FinanceMethod | null;
  receiptFileIds?: string[];
  balances: BalanceInput[];
  correctsId?: string | null;
  correctionReason?: string | null;
}

export interface EntryAuthor {
  id: string;
  kind: "admin" | "portal";
  name: string;
}

const ENTRY_SELECT = {
  id: true,
  seq: true,
  type: true,
  accountId: true,
  toAccountId: true,
  amountPesewas: true,
  category: true,
  occurredAt: true,
  correctsId: true,
  correctionDeltaPesewas: true,
} satisfies Prisma.FinanceEntrySelect;

function required(value: string | null | undefined, what: string, max: number): string {
  const v = (value ?? "").trim();
  if (!v) throw new FinanceEntryError(`${what} is required.`);
  if (v.length > max) throw new FinanceEntryError(`${what} can be at most ${max} characters.`);
  return v;
}

function whenOf(occurredAt: string, now: Date): Date {
  const at = new Date(occurredAt);
  if (Number.isNaN(at.getTime())) throw new FinanceEntryError("The date and time aren't valid.");
  if (at < EARLIEST) throw new FinanceEntryError("The date is too far in the past.");
  if (at.getTime() > now.getTime() + DAY_MS) throw new FinanceEntryError("The date can't be in the future.");
  return at;
}

function amountOk(p: number, allowZero: boolean): void {
  if (!Number.isInteger(p) || p < (allowZero ? 0 : 1) || p > MAX_AMOUNT_PESEWAS) {
    throw new FinanceEntryError(allowZero ? "The amount must be GH₵0 or more." : "The amount must be more than GH₵0.");
  }
}

/** Submits one entry; returns its id. Throws FinanceEntryError with words for the person. */
export async function createEntry(prisma: PrismaClient, author: EntryAuthor, input: EntryInput, now: Date = new Date()): Promise<{ id: string }> {
  return prisma.$transaction(
    async (tx) => {
      // One entry at a time across the whole ledger.
      await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('campusride-finance-ledger'))`);

      const accounts = await tx.financeAccount.findMany({ select: { id: true, name: true } });
      const accountName = new Map(accounts.map((a) => [a.id, a.name]));
      const entries: LedgerEntry[] = await tx.financeEntry.findMany({ select: ENTRY_SELECT, orderBy: { seq: "asc" } });
      const byId = new Map(entries.map((e) => [e.id, e]));
      const opened = new Set(entries.filter((e) => e.type === "OPENING").map((e) => e.accountId));

      if (!accountName.has(input.accountId)) throw new FinanceEntryError("Pick an account.");
      const occurredAt = whenOf(input.occurredAt, now);
      const receipts = [...new Set(input.receiptFileIds ?? [])];

      let data: Omit<Prisma.FinanceEntryUncheckedCreateInput, "createdById" | "createdByKind" | "createdByName">;
      switch (input.type) {
        case "OPENING": {
          if (opened.has(input.accountId)) throw new FinanceEntryError("This account already has its opening balance. Fix it with a correction.", 409);
          amountOk(input.amountPesewas, true);
          data = {
            type: "OPENING",
            accountId: input.accountId,
            amountPesewas: input.amountPesewas,
            occurredAt,
            category: "OPENING",
            description: (input.description ?? "").trim().slice(0, 500) || "Opening balance",
            counterparty: "—",
            method: input.method ?? "BANK",
          };
          break;
        }
        case "IN":
        case "OUT":
        case "TRANSFER": {
          if (!opened.has(input.accountId)) throw new FinanceEntryError(`${accountName.get(input.accountId)} has no opening balance yet. Add it first.`, 409);
          amountOk(input.amountPesewas, false);
          let category: FinanceCategory;
          let toAccountId: string | null = null;
          if (input.type === "TRANSFER") {
            toAccountId = input.toAccountId ?? null;
            if (!toAccountId || !accountName.has(toAccountId)) throw new FinanceEntryError("Pick the account the money went to.");
            if (toAccountId === input.accountId) throw new FinanceEntryError("A transfer needs two different accounts.");
            if (!opened.has(toAccountId)) throw new FinanceEntryError(`${accountName.get(toAccountId)} has no opening balance yet. Add it first.`, 409);
            category = "TRANSFER";
          } else {
            const allowed = input.type === "IN" ? IN_CATEGORIES : OUT_CATEGORIES;
            if (!input.category || !allowed.includes(input.category)) throw new FinanceEntryError("Pick a category.");
            category = input.category;
          }
          if (!input.method) throw new FinanceEntryError("Pick how it was paid (MoMo, bank or cash).");
          if (receipts.length === 0) throw new FinanceEntryError("Upload at least one receipt.");
          data = {
            type: input.type,
            accountId: input.accountId,
            toAccountId,
            amountPesewas: input.amountPesewas,
            occurredAt,
            category,
            description: required(input.description, "A description", 500),
            counterparty: required(input.counterparty, input.type === "IN" ? "Received from" : "Paid to", 120),
            method: input.method,
          };
          break;
        }
        case "CORRECTION": {
          const original = input.correctsId ? byId.get(input.correctsId) : undefined;
          if (!original) throw new FinanceEntryError("Pick the entry this corrects.");
          if (original.type === "CORRECTION") throw new FinanceEntryError("Correct the original entry, not a correction of it.");
          amountOk(input.amountPesewas, true);
          const before = amountInForce(original.id, entries)!;
          const delta = input.amountPesewas - before;
          const full = await tx.financeEntry.findUniqueOrThrow({ where: { id: original.id }, select: { method: true, counterparty: true } });
          data = {
            type: "CORRECTION",
            accountId: original.accountId,
            toAccountId: original.toAccountId,
            amountPesewas: input.amountPesewas,
            occurredAt,
            category: original.category,
            description: required(input.correctionReason, "The reason", 500),
            counterparty: full.counterparty,
            method: full.method,
            correctsId: original.id,
            correctionReason: required(input.correctionReason, "The reason", 500),
            correctionDeltaPesewas: delta,
          };
          break;
        }
        default:
          throw new FinanceEntryError("Unknown kind of entry.");
      }

      // The accounts this entry touches, and the books' balance of each after it.
      const draft: LedgerEntry = {
        id: "__new__",
        seq: Number.MAX_SAFE_INTEGER,
        type: data.type,
        accountId: data.accountId,
        toAccountId: data.toAccountId ?? null,
        amountPesewas: data.amountPesewas,
        category: data.category,
        occurredAt,
        correctsId: data.correctsId ?? null,
        correctionDeltaPesewas: data.correctionDeltaPesewas ?? null,
      };
      const touched = accountsTouched(draft, byId);
      const balances = ledgerBalances(entries);
      const given = new Map(input.balances.map((b) => [b.accountId, b]));
      for (const accountId of touched) {
        if (!given.has(accountId)) throw new FinanceEntryError(`Type the balance left on ${accountName.get(accountId)} and upload a screenshot of it.`);
      }
      if (given.size !== input.balances.length || [...given.keys()].some((a) => !touched.includes(a))) {
        throw new FinanceEntryError("Give one balance for each account this entry touches, and no others.");
      }
      const effects = new Map(effectsOf(draft, byId).map((fx) => [fx.accountId, fx.pesewas]));

      // Files: uploaded by this person, for this purpose, not yet used.
      const screenshots = touched.map((a) => given.get(a)!.screenshotFileId);
      const fileIds = [...receipts, ...screenshots];
      if (new Set(fileIds).size !== fileIds.length) throw new FinanceEntryError("Each file can be used once.");
      const files = await tx.financeFile.findMany({ where: { id: { in: fileIds } }, select: { id: true, purpose: true, uploadedById: true, entryId: true } });
      const fileById = new Map(files.map((f) => [f.id, f]));
      for (const [ids, purpose] of [
        [receipts, "RECEIPT"],
        [screenshots, "BALANCE_SCREENSHOT"],
      ] as const) {
        for (const fid of ids) {
          const f = fileById.get(fid);
          if (!f || f.uploadedById !== author.id || f.entryId !== null || f.purpose !== purpose) {
            throw new FinanceEntryError(purpose === "RECEIPT" ? "A receipt is missing. Upload it again." : "A balance screenshot is missing. Upload it again.");
          }
        }
      }

      const typedFor = (accountId: string) => {
        const b = given.get(accountId)!;
        if (!Number.isInteger(b.balancePesewas) || Math.abs(b.balancePesewas) > MAX_AMOUNT_PESEWAS * 10) throw new FinanceEntryError("A balance isn't a valid amount.");
        // An opening balance IS the balance.
        return data.type === "OPENING" ? data.amountPesewas : b.balancePesewas;
      };

      const created = await tx.financeEntry.create({
        data: { ...data, createdById: author.id, createdByKind: author.kind, createdByName: author.name.slice(0, 60) },
        select: { id: true },
      });
      for (const accountId of touched) {
        const expected = (balances.get(accountId) ?? 0) + (effects.get(accountId) ?? 0);
        const typed = typedFor(accountId);
        await tx.financeBalanceCheck.create({
          data: { entryId: created.id, accountId, typedPesewas: typed, expectedPesewas: expected, diffPesewas: typed - expected, screenshotFileId: given.get(accountId)!.screenshotFileId },
        });
      }
      await tx.financeFile.updateMany({ where: { id: { in: fileIds }, entryId: null }, data: { entryId: created.id } });
      return created;
    },
    { timeout: 20_000 },
  );
}

// ── Reading the books ───────────────────────────────────────────────────────

const FULL_SELECT = {
  ...ENTRY_SELECT,
  description: true,
  counterparty: true,
  method: true,
  correctionReason: true,
  createdAt: true,
  createdByName: true,
  createdByKind: true,
  checks: { select: { accountId: true, typedPesewas: true, expectedPesewas: true, diffPesewas: true, entryId: true, screenshot: { select: FILE_META_SELECT } } },
  files: { where: { purpose: "RECEIPT" }, select: FILE_META_SELECT, orderBy: { createdAt: "asc" } },
} satisfies Prisma.FinanceEntrySelect;

type FullEntry = Prisma.FinanceEntryGetPayload<{ select: typeof FULL_SELECT }>;

export interface Books {
  accounts: Array<{ id: string; name: string; holder: string; position: number; createdAt: Date }>;
  entries: FullEntry[];
  checks: LedgerCheck[];
}

/** Every account, entry and balance check (the finance data is small: hundreds of rows). */
export async function loadBooks(prisma: PrismaClient): Promise<Books> {
  const [accounts, entries] = await Promise.all([
    prisma.financeAccount.findMany({ orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, holder: true, position: true, createdAt: true } }),
    prisma.financeEntry.findMany({ select: FULL_SELECT, orderBy: { seq: "asc" } }),
  ]);
  return { accounts, entries, checks: entries.flatMap((e) => e.checks) };
}

/** One entry as the finance pages show it, with its flags worked out. */
export function entryView(e: FullEntry, books: Books, statuses: ReturnType<typeof flagStatuses>) {
  const name = new Map(books.accounts.map((a) => [a.id, a.name]));
  const seqOf = new Map(books.entries.map((x) => [x.id, x.seq]));
  const corrections = books.entries.filter((x) => x.correctsId === e.id);
  const checks = e.checks.map((c) => {
    const s = statuses.get(checkKey(e.id, c.accountId));
    return {
      accountId: c.accountId,
      accountName: name.get(c.accountId) ?? "Account",
      typedPesewas: c.typedPesewas,
      expectedPesewas: c.expectedPesewas,
      diffPesewas: c.diffPesewas,
      status: s?.status ?? (c.diffPesewas === 0 ? "ok" : "open"),
      clearedBySeq: s?.clearedByEntryId ? (seqOf.get(s.clearedByEntryId) ?? null) : null,
      screenshot: fileMeta(c.screenshot),
    };
  });
  return {
    id: e.id,
    seq: e.seq,
    type: e.type,
    account: { id: e.accountId, name: name.get(e.accountId) ?? "Account" },
    toAccount: e.toAccountId ? { id: e.toAccountId, name: name.get(e.toAccountId) ?? "Account" } : null,
    amountPesewas: e.amountPesewas,
    /** For an entry that was corrected: its amount now. */
    amountInForcePesewas: e.type === "CORRECTION" ? null : amountInForce(e.id, books.entries),
    occurredAt: e.occurredAt.toISOString(),
    createdAt: e.createdAt.toISOString(),
    category: e.category,
    categoryLabel: CATEGORY_LABELS[e.category],
    description: e.description,
    counterparty: e.counterparty,
    method: e.method,
    createdBy: { name: e.createdByName, kind: e.createdByKind },
    corrects: e.correctsId ? { id: e.correctsId, seq: seqOf.get(e.correctsId) ?? null } : null,
    correctionReason: e.correctionReason,
    correctionDeltaPesewas: e.correctionDeltaPesewas,
    correctedBy: corrections.map((c) => ({ id: c.id, seq: c.seq })),
    checks,
    /** Any balance check on it still open. */
    flagged: checks.some((c) => c.status === "open"),
    receipts: e.files.map(fileMeta),
  };
}

export type EntryView = ReturnType<typeof entryView>;
