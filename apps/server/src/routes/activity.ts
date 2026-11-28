import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { useRequestValidation } from "../http/validation";
import { adminOnly, requireAdmin, requireAuth } from "../middleware/auth";
import { staffOnly } from "../middleware/staff";
import { object, oneOf, text } from "../http/schemas";
import { ACTIVITY_KINDS, recordActivity, type ActivityKind } from "../services/activity/log";
import { touchPortalSession } from "../services/portal/sessions";

/**
 * The activity log (admin site → Activity log, admins only), and the page
 * views the site reports for it.
 *
 *   POST /activity/page-view   the site opened a page (admins and portal users);
 *                              for a portal user it also counts as activity
 *   GET  /admin/activity       the log, newest first, by person, date range and kind
 *
 * installAdminActionLog adds a row for every change an admin makes on an
 * /admin route ("admin.request"), so nothing an admin does is missing even
 * where a route writes no row of its own.
 */

const SCHEMAS = {
  pageView: { body: object({ path: text(200, { nonEmpty: true }) }, ["path"]) },
  list: {
    querystring: object({
      actor: text(64),
      from: text(40),
      to: text(40),
      kind: oneOf(Object.keys(ACTIVITY_KINDS)),
      before: text(40),
    }),
  },
};

const PAGE = 200;

const startedAt = new WeakMap<FastifyRequest, Date>();

/**
 * Records every successful change an admin makes on /admin routes that
 * didn't write a row of its own (most do: "driver.approve", "ride.cancel"…),
 * so every admin action is in the log exactly once.
 */
export function installAdminActionLog(app: FastifyInstance, prisma: PrismaClient): void {
  // These routes always write their own, more specific rows.
  const own = ["/admin/portal-users", "/admin/finance"];
  app.addHook("onRequest", async (request) => {
    if (request.method !== "GET" && request.url.startsWith("/admin")) startedAt.set(request, new Date());
  });
  app.addHook("onResponse", async (request: FastifyRequest, reply) => {
    const url = request.routeOptions?.url ?? "";
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    if (!url.startsWith("/admin") || reply.statusCode >= 400) return;
    if (own.some((p) => url.startsWith(p))) return;
    if (request.user?.role !== "ADMIN") return;
    const since = startedAt.get(request);
    if (since && (await prisma.adminAuditLog.count({ where: { actor: request.user.userId, timestamp: { gte: since } } })) > 0) return;
    const params = (request.params ?? {}) as Record<string, unknown>;
    const target = typeof params.id === "string" ? params.id : url;
    await recordActivity(prisma, request, { actor: request.user.userId, action: "admin.request", target, reason: `${request.method} ${url}` });
  });
}

export function registerActivityRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  useRequestValidation(app);

  app.post("/activity/page-view", { onRequest: staffOnly(["ADMIN", "FINANCE", "INVESTOR"]), schema: SCHEMAS.pageView }, async (request, reply) => {
    const { path } = request.body as { path: string };
    // Only the path: a query string can hold a search for a phone number.
    const clean = path.split(/[?#]/)[0]!.slice(0, 120) || "/";
    const staff = request.staff!;
    if (staff.sessionId) await touchPortalSession(prisma, staff.sessionId);
    await recordActivity(prisma, request, { actor: staff.id, action: "page.view", target: clean });
    return reply.code(204).send();
  });

  app.get("/admin/activity", { onRequest: [requireAuth, adminOnly], schema: SCHEMAS.list }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const q = request.query as { actor?: string; from?: string; to?: string; kind?: ActivityKind; before?: string };
    const time: Prisma.DateTimeFilter = {};
    for (const [key, raw] of [
      ["gte", q.from],
      ["lt", q.to],
      ["lt", q.before],
    ] as const) {
      if (!raw) continue;
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return reply.code(400).send({ error: "Dates must be ISO times" });
      // `before` (the next page) and `to` both bound the end: the earlier wins.
      if (key === "lt" && time.lt instanceof Date && time.lt < d) continue;
      time[key] = d;
    }
    const where: Prisma.AdminAuditLogWhereInput = {
      ...(q.actor ? { actor: q.actor } : {}),
      ...(Object.keys(time).length ? { timestamp: time } : {}),
      ...(q.kind ? { OR: ACTIVITY_KINDS[q.kind].map((prefix) => ({ action: { startsWith: prefix } })) } : {}),
    };
    const rows = await prisma.adminAuditLog.findMany({ where, orderBy: [{ timestamp: "desc" }, { id: "desc" }], take: PAGE + 1 });
    const page = rows.slice(0, PAGE);

    const [admins, portal] = await Promise.all([
      prisma.user.findMany({ where: { role: "ADMIN" }, select: { id: true, name: true } }),
      prisma.portalUser.findMany({ select: { id: true, name: true, role: true } }),
    ]);
    const people = new Map<string, { id: string; name: string; kind: "admin" | "portal"; role: string }>();
    for (const a of admins) people.set(a.id, { id: a.id, name: a.name, kind: "admin", role: "ADMIN" });
    for (const p of portal) people.set(p.id, { id: p.id, name: p.name, kind: "portal", role: p.role });
    // A row's actor that isn't an admin or portal user now (an old account): its name if we still have it.
    const missing = [...new Set(page.map((r) => r.actor).filter((a) => a !== "unknown" && !people.has(a)))];
    const others = missing.length ? await prisma.user.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, role: true } }) : [];
    const otherById = new Map(others.map((o) => [o.id, o]));
    // Files and portal users named in the rows, so they read as words.
    const fileIds = page.filter((r) => r.action.startsWith("file.")).map((r) => r.target);
    const files = fileIds.length ? await prisma.financeFile.findMany({ where: { id: { in: fileIds } }, select: { id: true, entry: { select: { seq: true } } } }) : [];
    const fileEntry = new Map(files.map((f) => [f.id, f.entry?.seq ?? null]));

    return reply.send({
      rows: page.map((r) => {
        const who = people.get(r.actor) ?? (otherById.get(r.actor) ? { id: r.actor, name: otherById.get(r.actor)!.name, kind: "other" as const, role: otherById.get(r.actor)!.role } : null);
        return {
          id: r.id,
          at: r.timestamp.toISOString(),
          actor: who ?? { id: r.actor, name: r.actor === "unknown" ? "Unknown" : "Unknown account", kind: "unknown" as const, role: null },
          action: r.action,
          target: r.target,
          targetPerson: people.get(r.target)?.name ?? null,
          entrySeq: fileEntry.get(r.target) ?? null,
          reason: r.reason,
          ip: r.ip,
          userAgent: r.userAgent,
        };
      }),
      nextBefore: rows.length > PAGE ? page[page.length - 1]!.timestamp.toISOString() : null,
      people: [...people.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
    });
  });
}
