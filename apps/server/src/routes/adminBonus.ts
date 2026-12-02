import type { FastifyInstance, FastifyReply } from "fastify";
import type { CashPaymentMethod, PrismaClient } from "@prisma/client";
import { LAUNCH_BONUS_BOUNDS, launchBonusProblem, type BonusTier } from "@rida/shared";
import { useRequestValidation } from "../http/validation";
import { adminOnly, requireAdmin, requireAuth } from "../middleware/auth";
import { boolean, empty, id, integer, object, oneOf, text } from "../http/schemas";
import { RULES } from "../rateLimit/rules";
import { CashPaymentError, recordPayout } from "../services/admin/cash";
import { accraDay } from "../services/admin/period";
import { bonusReport } from "../services/bonus/report";
import { getBonusSettings, saveBonusSettings } from "../services/bonus/settings";
import { periodOr400 } from "./adminDashboard";

/**
 * The December launch bonus on the admin site (Payouts & commission → Bonus):
 * the daily report, the settings (on/off, tiers, first and last day, the
 * counting rules), and recording money paid out to a driver CampusRide owes
 * (their bonus was bigger than their commission). Every change is
 * audit-logged and counts against the admin's change limit.
 */

const write = { limits: { user: [RULES.adminWrite] } };
const day = text(10, { nullable: true });
const B = LAUNCH_BONUS_BOUNDS;

const SCHEMAS = {
  report: { querystring: object({ from: text(40), to: text(40) }, ["from", "to"]) },
  settings: { querystring: empty },
  saveSettings: {
    body: object(
      {
        enabled: boolean,
        tiers: {
          type: "array",
          minItems: B.tiers.min,
          maxItems: B.tiers.max,
          items: object({ riders: integer(B.riders.min, B.riders.max), pesewas: integer(B.pesewas.min, B.pesewas.max) }, ["riders", "pesewas"]),
        },
        startsOn: day,
        endsOn: text(10, { nonEmpty: true }),
        minTripMeters: integer(B.minTripMeters.min, B.minTripMeters.max),
        maxPerRiderPerDay: integer(B.maxPerRiderPerDay.min, B.maxPerRiderPerDay.max),
      },
      ["enabled", "tiers", "endsOn", "minTripMeters", "maxPerRiderPerDay"],
    ),
  },
  recordPayout: {
    body: object(
      {
        driverId: id,
        amountPesewas: integer(1, 10_000_000),
        method: oneOf(["CASH", "MOMO", "OTHER"]),
        note: text(500, { nullable: true }),
        paidAt: text(40),
      },
      ["driverId", "amountPesewas", "method"],
    ),
  },
};

function sendError(reply: FastifyReply, err: unknown) {
  if (err instanceof CashPaymentError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

function settingsView(s: Awaited<ReturnType<typeof getBonusSettings>>) {
  return {
    enabled: s.enabled,
    tiers: s.tiers,
    startsOn: s.startsOn,
    endsOn: s.endsOn,
    minTripMeters: s.minTripMeters,
    maxPerRiderPerDay: s.maxPerRiderPerDay,
    updatedAt: s.updatedAt?.toISOString() ?? null,
    updatedBy: s.updatedBy,
  };
}

export function registerAdminBonusRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  useRequestValidation(app);
  const gate = { onRequest: [requireAuth, adminOnly] };

  /** The daily bonus report for a period: per driver per day, per day, per week, balances. */
  app.get("/admin/bonus", { ...gate, schema: SCHEMAS.report }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const p = periodOr400(request.query, reply);
    if (!p) return;
    return reply.send(await bonusReport(prisma, accraDay(p.from), accraDay(new Date(p.to.getTime() - 1))));
  });

  app.get("/admin/bonus/settings", { ...gate, schema: SCHEMAS.settings }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    return reply.send(settingsView(await getBonusSettings(prisma)));
  });

  /** Saves the bonus settings. Turned on for the first time: today is the first day. */
  app.put("/admin/bonus/settings", { ...gate, schema: SCHEMAS.saveSettings, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as {
      enabled: boolean;
      tiers: BonusTier[];
      startsOn?: string | null;
      endsOn: string;
      minTripMeters: number;
      maxPerRiderPerDay: number;
    };
    const tiers = [...body.tiers].sort((a, b) => a.riders - b.riders);
    const current = await getBonusSettings(prisma);
    const startsOn = body.startsOn !== undefined ? body.startsOn : current.startsOn;
    const problem = launchBonusProblem({ ...body, tiers, startsOn: startsOn ?? (body.enabled ? accraDay(new Date()) : null) });
    if (problem) return reply.code(400).send({ error: problem });
    const saved = await saveBonusSettings(prisma, { ...body, tiers, startsOn: body.startsOn }, request.user!.userId);
    return reply.send(settingsView(saved));
  });

  /** Records money CampusRide paid a driver it owes (never more than it owes them). */
  app.post("/admin/cash/payouts", { ...gate, schema: SCHEMAS.recordPayout, config: write }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as { driverId: string; amountPesewas: number; method: CashPaymentMethod; note?: string | null; paidAt?: string };
    const driver = await prisma.driver.findFirst({ where: { OR: [{ id: body.driverId }, { userId: body.driverId }], user: { isReviewDemo: false } }, select: { userId: true } });
    if (!driver) return reply.code(404).send({ error: "Driver not found" });
    const paidAt = body.paidAt ? new Date(body.paidAt) : new Date();
    if (Number.isNaN(paidAt.getTime())) return reply.code(400).send({ error: "paidAt must be an ISO time" });
    try {
      const payout = await recordPayout(prisma, {
        driverUserId: driver.userId,
        amountPesewas: body.amountPesewas,
        method: body.method,
        note: body.note?.trim() || null,
        paidAt,
        adminId: request.user!.userId,
      });
      return reply.code(201).send({ payout: { id: payout.id, amountPesewas: payout.amountPesewas, paidAt: payout.paidAt.toISOString() } });
    } catch (err) {
      return sendError(reply, err);
    }
  });
}
