import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { useRequestValidation } from "../http/validation";
import { staffOnly } from "../middleware/staff";
import { idParams, noInput, object, oneOf, text } from "../http/schemas";
import { cached } from "../services/admin/cache";
import { LAUNCH_DAY, loadKpis } from "../services/admin/kpis";
import { accraDay, periodKey, startOfAccraDay } from "../services/admin/period";
import { getCommissionTerms } from "../services/commission/settings";
import { FEED_STATUSES, requestsFeed, type FeedStatus } from "../services/investor/requestsFeed";
import { periodOr400 } from "./adminDashboard";
import { bonusTotals } from "../services/bonus/report";
import { cancellationsBody, supplyDemandBody } from "./adminInsights";
import { refusedBookingsBody } from "./adminDispatch";
import { scheduledDayForAdmin, scheduledTomorrow } from "../services/scheduled/admin";
import { scheduledCarDetail, scheduledCarsForDay } from "../services/scheduled/adminDetail";

/**
 * The investor portal's data (admins can open it too):
 *
 *   GET /investor/requests        the live requests feed for one day (services/investor/requestsFeed.ts)
 *   GET /investor/kpis            the Overview KPIs, exactly the admin's numbers
 *   GET /investor/supply-demand   Supply & demand, exactly the admin's numbers
 *   GET /investor/cancellations   Cancellations: the counts and reasons, without the list of rides
 *   GET /investor/refused-bookings   Refused bookings (on Supply & demand): counts only, anonymous
 *   GET /investor/scheduled-tomorrow  Overview's tomorrow's scheduled rides: counts, times and zones, no names
 *   GET /investor/scheduled       one day's scheduled cars and bookings: "Rider 1", places, times, statuses; no names
 *   GET /investor/scheduled/cars/:id  one car's timeline, the same way
 *
 * NOTHING personal is ever sent from here: no rider or driver names, phone
 * numbers, plates, photos, exact GPS points, notes, chats or account ids.
 * Each answer is built from aggregates or from the feed's own fields, and
 * a last check (privacyGuard) refuses to send any answer that carries a
 * field named like personal data. routes/investorPrivacy.test.ts proves it
 * with real names and numbers in the database.
 */

const ROLES = ["ADMIN", "INVESTOR"] as const;

/** JSON keys that never appear in an investor answer. */
export const PERSONAL_KEYS = /"(phone|maskedPhone|phoneNumber|plate|photoUrl|latitude|longitude|lat|lng|pickupLat|pickupLng|dropoffLat|dropoffLng|riderId|driverId|userId|driverUserId|riderName|riderFirstNames|driverName|passenger|passengers|note|riderCancelNote|pickupNote|comment|email|emergencyContactName|emergencyContactPhone|chat|messages)"\s*:/;

/** onSend for every investor route: an answer with a personal field is never sent. */
export async function privacyGuard(request: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  if (typeof payload === "string" && reply.statusCode < 400 && PERSONAL_KEYS.test(payload)) {
    request.log.error({ event: "investor_privacy_block", url: request.routeOptions.url }, "Investor answer carried a personal field; refused");
    reply.code(500);
    return JSON.stringify({ error: "This answer couldn't be sent." });
  }
  return payload;
}

const period = { from: text(40), to: text(40) };

const SCHEMAS = {
  requests: { querystring: object({ day: text(10), status: oneOf(FEED_STATUSES) }) },
  period: { querystring: object(period, ["from", "to"]) },
  none: noInput,
  day: { querystring: object({ day: text(10) }) },
  car: { params: idParams, querystring: noInput.querystring },
};

export function registerInvestorRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  useRequestValidation(app);
  const gate = { onRequest: staffOnly(ROLES), onSend: privacyGuard };

  app.get("/investor/requests", { ...gate, schema: SCHEMAS.requests }, async (request, reply) => {
    const q = request.query as { day?: string; status?: FeedStatus };
    const day = q.day ?? accraDay(new Date());
    const from = startOfAccraDay(day);
    if (!from) return reply.code(400).send({ error: "day must be YYYY-MM-DD" });
    const to = new Date(from.getTime() + 24 * 60 * 60_000);
    const feed = await requestsFeed(prisma, from, to, q.status ?? null);
    return reply.send({ day, ...feed });
  });

  app.get("/investor/kpis", { ...gate, schema: SCHEMAS.period }, async (request, reply) => {
    const p = periodOr400(request.query, reply);
    if (!p) return;
    const body = await cached(`kpis:${periodKey(p)}`, async () => {
      const terms = await getCommissionTerms(prisma);
      return { generatedAt: new Date().toISOString(), launchDay: LAUNCH_DAY, ...(await loadKpis(prisma, p, terms.rateBps)) };
    });
    return reply.send(body);
  });

  /** The December launch bonus: totals per day and week, and what CampusRide owes drivers. No names. */
  app.get("/investor/bonus", { ...gate, schema: SCHEMAS.period }, async (request, reply) => {
    const p = periodOr400(request.query, reply);
    if (!p) return;
    return reply.send(await bonusTotals(prisma, accraDay(p.from), accraDay(new Date(p.to.getTime() - 1))));
  });

  app.get("/investor/supply-demand", { ...gate, schema: SCHEMAS.period }, async (request, reply) => {
    const p = periodOr400(request.query, reply);
    if (!p) return;
    return reply.send(await supplyDemandBody(prisma, p));
  });

  app.get("/investor/refused-bookings", { ...gate, schema: SCHEMAS.period }, async (request, reply) => {
    const p = periodOr400(request.query, reply);
    if (!p) return;
    return reply.send(await refusedBookingsBody(prisma, p));
  });

  app.get("/investor/scheduled-tomorrow", { ...gate, schema: SCHEMAS.none }, async (_request, reply) => {
    return reply.header("cache-control", "no-store").send(await scheduledTomorrow(prisma, { riderNames: false }));
  });

  app.get("/investor/scheduled", { ...gate, schema: SCHEMAS.day }, async (request, reply) => {
    const { day } = (request.query ?? {}) as { day?: string };
    if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return reply.code(400).send({ error: "day must be YYYY-MM-DD" });
    const { from, day: key, totals, recent } = await scheduledDayForAdmin(prisma, day ?? null);
    // No slots (they carry drivers' names): the cars without people.
    return reply.header("cache-control", "no-store").send({ day: key, totals, recent, slots: [], cars: await scheduledCarsForDay(prisma, from, { people: false }) });
  });

  app.get("/investor/scheduled/cars/:id", { ...gate, schema: SCHEMAS.car }, async (request, reply) => {
    const detail = await scheduledCarDetail(prisma, (request.params as { id: string }).id, { people: false });
    if (!detail) return reply.code(404).send({ error: "Scheduled car not found." });
    return reply.header("cache-control", "no-store").send(detail);
  });

  app.get("/investor/cancellations", { ...gate, schema: SCHEMAS.period }, async (request, reply) => {
    const p = periodOr400(request.query, reply);
    if (!p) return;
    const body = await cancellationsBody(prisma, p);
    return reply.send({
      generatedAt: body.generatedAt,
      cancellations: body.cancellations,
      requests: body.requests,
      rate: body.rate,
      byWho: body.byWho,
      beforeMatch: body.beforeMatch,
      afterMatch: body.afterMatch,
      byHour: body.byHour,
      reasons: body.reasons,
      // Scheduled rides: counts and reasons only (no notes).
      scheduled: body.scheduled,
      // The list of cancelled rides names riders and drivers: not here.
      rides: [],
      driverCancels: { count: body.driverCancels.count, reasons: body.driverCancels.reasons, rows: [] },
    });
  });
}
