import type { FastifyInstance, FastifyReply } from "fastify";
import type { FinanceCategory, FinanceEntryType, FinanceFilePurpose, FinanceMethod, PrismaClient } from "@prisma/client";
import { useRequestValidation } from "../http/validation";
import { adminOnly, requireAdmin, requireAuth } from "../middleware/auth";
import { staffName, staffOnly } from "../middleware/staff";
import { boolean, id, idParams, integer, nullableId, object, oneOf, phone as phoneSchema, text } from "../http/schemas";
import { normalizePhone } from "../lib/phone";
import { RULES } from "../rateLimit/rules";
import { driverBalances } from "../services/admin/cash";
import { parsePeriod } from "../services/admin/period";
import { recordActivity } from "../services/activity/log";
import { FinanceFileError, MAX_BASE64_LENGTH, storeUpload, fileMeta } from "../services/finance/files";
import { FinanceEntryError, MAX_AMOUNT_PESEWAS, createEntry, entryView, loadBooks, type Books, type EntryInput, type EntryView } from "../services/finance/entries";
import { CATEGORY_LABELS, IN_CATEGORIES, OUT_CATEGORIES, differenceWords, flagStatuses, ledgerBalances, rangeTotals } from "../services/finance/ledger";
import { alertRecipients, getAlertSettings, sendEntryAlert } from "../services/finance/alerts";

/**
 * The finance pages (admin site → Finance). Who may do what, enforced here:
 *
 *   read the books, open receipts and screenshots   ADMIN, FINANCE, INVESTOR
 *   upload files, submit entries                    ADMIN, FINANCE
 *   add an account, change who gets the alerts      ADMIN
 *
 * Entries are never edited or deleted (there is no route for it, and the
 * database refuses it); a mistake is fixed with a CORRECTION entry. Every
 * entry, file view and change is written to the activity log, and every
 * entry sends the alert text (services/finance/alerts.ts).
 */

const READ = ["ADMIN", "FINANCE", "INVESTOR"] as const;
const WRITE = ["ADMIN", "FINANCE"] as const;

const TYPES: readonly FinanceEntryType[] = ["OPENING", "IN", "OUT", "TRANSFER", "CORRECTION"];
const CATEGORIES = Object.keys(CATEGORY_LABELS) as FinanceCategory[];
const METHODS: readonly FinanceMethod[] = ["MOMO", "BANK", "CASH"];
const PURPOSES: readonly FinanceFilePurpose[] = ["RECEIPT", "BALANCE_SCREENSHOT"];
const MAX_BALANCE = MAX_AMOUNT_PESEWAS * 10;

const range = { from: text(40), to: text(40) };

const SCHEMAS = {
  summary: { querystring: object(range) },
  entries: {
    querystring: object({ ...range, accountId: id, type: oneOf(TYPES), flagged: oneOf(["true", "false"]) }),
  },
  entry: { params: idParams, querystring: object({}) },
  create: {
    body: object(
      {
        type: oneOf(TYPES),
        accountId: id,
        toAccountId: nullableId,
        amountPesewas: integer(0, MAX_AMOUNT_PESEWAS),
        occurredAt: text(40, { nonEmpty: true }),
        category: oneOf(CATEGORIES, { nullable: true }),
        description: text(500, { nullable: true }),
        counterparty: text(120, { nullable: true }),
        method: oneOf(METHODS, { nullable: true }),
        receiptFileIds: { type: "array", items: id, maxItems: 10 },
        balances: {
          type: "array",
          maxItems: 2,
          items: object({ accountId: id, balancePesewas: integer(-MAX_BALANCE, MAX_BALANCE), screenshotFileId: id }, ["accountId", "balancePesewas", "screenshotFileId"]),
        },
        correctsId: nullableId,
        correctionReason: text(500, { nullable: true }),
      },
      ["type", "accountId", "amountPesewas", "occurredAt", "balances"],
    ),
  },
  upload: {
    body: object(
      { purpose: oneOf(PURPOSES), fileName: text(200, { nonEmpty: true }), dataBase64: text(MAX_BASE64_LENGTH, { nonEmpty: true }) },
      ["purpose", "fileName", "dataBase64"],
    ),
  },
  file: { params: idParams, querystring: object({ download: oneOf(["true", "false"]) }) },
  account: { body: object({ name: text(60, { nonEmpty: true }), holder: text(120, { nonEmpty: true }) }, ["name", "holder"]) },
  alerts: { querystring: object({}) },
  saveAlerts: {
    body: object({ admins: boolean, investors: boolean, extraPhones: { type: "array", items: phoneSchema, maxItems: 10 } }, ["admins", "investors", "extraPhones"]),
  },
};

export interface FinanceRouteDeps {
  /** Sends the alert text for a new entry (tests pass a fake). */
  sendAlert?: (prisma: PrismaClient, entry: EntryView) => Promise<{ sent: number; failed: number; recipients: number }>;
}

/** `?from=&to=` as a range: both or neither (all time). */
function rangeOr400(query: { from?: string; to?: string }, reply: FastifyReply): { from: Date | null; to: Date | null } | null {
  if (!query.from && !query.to) return { from: null, to: null };
  const p = parsePeriod(query);
  if ("error" in p) {
    void reply.code(400).send({ error: p.error });
    return null;
  }
  return p;
}

/** The top of the Finance page: balances, totals for the range, and every mismatch still open. */
export function summaryView(books: Books, from: Date | null, to: Date | null) {
  const statuses = flagStatuses(books.entries, books.checks);
  const ledger = ledgerBalances(books.entries);
  const seqOf = new Map(books.entries.map((e) => [e.id, e.seq]));
  const lastCheck = new Map<string, (typeof books.checks)[number]>();
  for (const c of [...books.checks].sort((a, b) => (seqOf.get(a.entryId) ?? 0) - (seqOf.get(b.entryId) ?? 0))) lastCheck.set(c.accountId, c);
  const open = [...statuses.values()].filter((s) => s.status === "open");
  const accountName = new Map(books.accounts.map((a) => [a.id, a.name]));
  const accounts = books.accounts.map((a) => {
    const last = lastCheck.get(a.id);
    const flags = open.filter((s) => s.accountId === a.id);
    return {
      id: a.id,
      name: a.name,
      holder: a.holder,
      opened: books.entries.some((e) => e.type === "OPENING" && e.accountId === a.id),
      /** The balance as last typed (and screenshotted). */
      balancePesewas: last?.typedPesewas ?? null,
      /** What the books say it should be. */
      expectedPesewas: last ? (ledger.get(a.id) ?? 0) : null,
      /** Latest typed − expected (below 0: missing). */
      diffPesewas: last ? last.diffPesewas : 0,
      differenceText: last ? differenceWords(last.diffPesewas) : null,
      openFlags: flags.length,
      lastEntryAt: last ? books.entries.find((e) => e.id === last.entryId)?.createdAt.toISOString() ?? null : null,
    };
  });
  const totals = rangeTotals(books.entries, from, to);
  return {
    generatedAt: new Date().toISOString(),
    range: { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null },
    accounts,
    totals,
    mismatches: {
      open: open.length,
      missingPesewas: open.filter((s) => s.diffPesewas < 0).reduce((n, s) => n - s.diffPesewas, 0),
      extraPesewas: open.filter((s) => s.diffPesewas > 0).reduce((n, s) => n + s.diffPesewas, 0),
      list: open.map((s) => ({
        entryId: s.entryId,
        seq: seqOf.get(s.entryId) ?? null,
        accountId: s.accountId,
        accountName: accountName.get(s.accountId) ?? "Account",
        diffPesewas: s.diffPesewas,
        text: differenceWords(s.diffPesewas),
      })),
    },
    categories: { in: IN_CATEGORIES.map((c) => ({ category: c, label: CATEGORY_LABELS[c] })), out: OUT_CATEGORIES.map((c) => ({ category: c, label: CATEGORY_LABELS[c] })) },
  };
}

export function registerFinanceRoutes(app: FastifyInstance, prisma: PrismaClient, deps: FinanceRouteDeps = {}): void {
  useRequestValidation(app);
  const sendAlert = deps.sendAlert ?? sendEntryAlert;

  app.get("/finance/summary", { onRequest: staffOnly(READ), schema: SCHEMAS.summary }, async (request, reply) => {
    const r = rangeOr400(request.query as { from?: string; to?: string }, reply);
    if (!r) return;
    const [books, drivers] = await Promise.all([loadBooks(prisma), driverMoneyTotals(prisma, r.from, r.to)]);
    return reply.send({ ...summaryView(books, r.from, r.to), drivers });
  });

  app.get("/finance/entries", { onRequest: staffOnly(READ), schema: SCHEMAS.entries }, async (request, reply) => {
    const q = request.query as { from?: string; to?: string; accountId?: string; type?: FinanceEntryType; flagged?: string };
    const r = rangeOr400(q, reply);
    if (!r) return;
    const books = await loadBooks(prisma);
    const statuses = flagStatuses(books.entries, books.checks);
    const views = books.entries
      .filter((e) => (!r.from || e.occurredAt >= r.from) && (!r.to || e.occurredAt < r.to))
      .filter((e) => !q.accountId || e.accountId === q.accountId || e.toAccountId === q.accountId)
      .filter((e) => !q.type || e.type === q.type)
      .map((e) => entryView(e, books, statuses))
      .filter((v) => q.flagged !== "true" || v.flagged)
      .sort((a, b) => b.seq - a.seq)
      .slice(0, 500);
    return reply.send({ entries: views });
  });

  app.get("/finance/entries/:id", { onRequest: staffOnly(READ), schema: SCHEMAS.entry }, async (request, reply) => {
    const { id: entryId } = request.params as { id: string };
    const books = await loadBooks(prisma);
    const entry = books.entries.find((e) => e.id === entryId);
    if (!entry) return reply.code(404).send({ error: "Entry not found" });
    const statuses = flagStatuses(books.entries, books.checks);
    return reply.send({ entry: entryView(entry, books, statuses) });
  });

  app.post(
    "/finance/uploads",
    { onRequest: staffOnly(WRITE), schema: SCHEMAS.upload, bodyLimit: MAX_BASE64_LENGTH + 4096, config: { limits: { user: [RULES.financeUpload] } } },
    async (request, reply) => {
      const body = request.body as { purpose: FinanceFilePurpose; fileName: string; dataBase64: string };
      try {
        const file = await storeUpload(prisma, { ...body, uploadedById: request.staff!.id });
        return reply.code(201).send({ file: fileMeta(file) });
      } catch (err) {
        if (err instanceof FinanceFileError) return reply.code(err.status).send({ error: err.message });
        throw err;
      }
    },
  );

  app.post("/finance/entries", { onRequest: staffOnly(WRITE), schema: SCHEMAS.create, config: { limits: { user: [RULES.financeEntry] } } }, async (request, reply) => {
    const staff = request.staff!;
    const author = { id: staff.id, kind: staff.kind, name: await staffName(staff) };
    let created: { id: string };
    try {
      created = await createEntry(prisma, author, request.body as EntryInput);
    } catch (err) {
      if (err instanceof FinanceEntryError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
    const books = await loadBooks(prisma);
    const entry = entryView(books.entries.find((e) => e.id === created.id)!, books, flagStatuses(books.entries, books.checks));
    const mismatch = entry.checks.filter((c) => c.diffPesewas !== 0).map((c) => `${c.accountName}: ${differenceWords(c.diffPesewas)}`);
    await recordActivity(prisma, request, {
      actor: staff.id,
      action: "finance.entry.create",
      target: entry.id,
      reason: `#${entry.seq} ${entry.type} ${entry.categoryLabel} ${entry.amountPesewas / 100}${mismatch.length ? ` MISMATCH ${mismatch.join("; ")}` : ""}`,
    });
    // The alert goes out after the answer; it never holds up or fails the entry.
    void sendAlert(prisma, entry).then((r) =>
      recordActivity(prisma, request, { actor: staff.id, action: "finance.alert.sent", target: entry.id, reason: `${r.sent} of ${r.recipients} texts sent` }),
    );
    return reply.code(201).send({ entry });
  });

  app.get("/finance/files/:id", { onRequest: staffOnly(READ), schema: SCHEMAS.file }, async (request, reply) => {
    const { id: fileId } = request.params as { id: string };
    const download = (request.query as { download?: string }).download === "true";
    const file = await prisma.financeFile.findUnique({ where: { id: fileId } });
    // An upload not yet on an entry is only its uploader's to see.
    if (!file || (file.entryId === null && file.uploadedById !== request.staff!.id)) return reply.code(404).send({ error: "File not found" });
    await recordActivity(prisma, request, { actor: request.staff!.id, action: download ? "file.download" : "file.open", target: file.id, reason: file.fileName });
    return reply
      .header("Content-Type", file.mimeType)
      .header("Content-Disposition", `${download ? "attachment" : "inline"}; filename="${file.fileName.replace(/"/g, "")}"`)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
      .send(Buffer.from(file.data));
  });

  // ── Admin only ───────────────────────────────────────────────────────────

  const gate = { onRequest: [requireAuth, adminOnly] };
  const write = { limits: { user: [RULES.adminWrite] } };

  app.post("/admin/finance/accounts", { ...gate, schema: SCHEMAS.account, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as { name: string; holder: string };
    const name = body.name.trim();
    const holder = body.holder.trim();
    if (!name || !holder) return reply.code(400).send({ error: "Give the account a name and say who holds it." });
    if (await prisma.financeAccount.findUnique({ where: { name } })) return reply.code(409).send({ error: "There is already an account with that name." });
    const count = await prisma.financeAccount.count();
    const account = await prisma.financeAccount.create({ data: { name, holder, createdBy: request.user!.userId, position: count } });
    await recordActivity(prisma, request, { actor: request.user!.userId, action: "finance.account.create", target: account.id, reason: `${name} (${holder})` });
    return reply.code(201).send({ account: { id: account.id, name: account.name, holder: account.holder } });
  });

  app.get("/admin/finance/alerts", { ...gate, schema: SCHEMAS.alerts }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const settings = await getAlertSettings(prisma);
    const by = settings.updatedBy ? await prisma.user.findUnique({ where: { id: settings.updatedBy }, select: { name: true } }) : null;
    return reply.send({
      settings: { admins: settings.admins, investors: settings.investors, extraPhones: settings.extraPhones },
      updatedAt: settings.updatedAt?.toISOString() ?? null,
      updatedBy: by?.name ?? null,
      recipients: await alertRecipients(prisma, settings),
    });
  });

  app.put("/admin/finance/alerts", { ...gate, schema: SCHEMAS.saveAlerts, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as { admins: boolean; investors: boolean; extraPhones: string[] };
    const phones: string[] = [];
    for (const raw of body.extraPhones) {
      if (!raw.trim()) continue;
      const p = normalizePhone(raw);
      if (!p) return reply.code(400).send({ error: `${raw} isn't a Ghana phone number.` });
      if (!phones.includes(p)) phones.push(p);
    }
    const data = { admins: body.admins, investors: body.investors, extraPhones: phones, updatedBy: request.user!.userId };
    const row = await prisma.financeAlertSetting.upsert({ where: { id: "finance-alerts" }, create: { id: "finance-alerts", ...data }, update: data });
    await recordActivity(prisma, request, {
      actor: request.user!.userId,
      action: "finance.alerts.update",
      target: "finance-alerts",
      reason: `admins ${row.admins ? "on" : "off"}, investors ${row.investors ? "on" : "off"}, ${row.extraPhones.length} extra number(s)`,
    });
    return reply.send({ settings: { admins: row.admins, investors: row.investors, extraPhones: row.extraPhones }, recipients: await alertRecipients(prisma) });
  });
}

/**
 * Drivers' money for the Finance page (2026-12-03), totals only (investors see
 * Finance too): the launch bonus earned in the range, what CampusRide owes
 * drivers now (bonus beyond their commission, to pay out), and what drivers
 * owe CampusRide now.
 */
async function driverMoneyTotals(prisma: PrismaClient, from: Date | null, to: Date | null) {
  const [balances, bonus] = await Promise.all([
    driverBalances(prisma),
    prisma.driverDailyBonus.aggregate({
      where: { day: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } },
      _sum: { amountPesewas: true },
    }),
  ]);
  let owedToDrivers = 0;
  let driversOwed = 0;
  let owedByDrivers = 0;
  for (const b of balances.values()) {
    if (b.balancePesewas < 0) {
      owedToDrivers += -b.balancePesewas;
      driversOwed += 1;
    } else owedByDrivers += b.balancePesewas;
  }
  return { bonusPesewas: bonus._sum.amountPesewas ?? 0, owedToDriversPesewas: owedToDrivers, driversOwed, owedByDriversPesewas: owedByDrivers };
}
