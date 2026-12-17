import type { FastifyInstance, FastifyReply } from "fastify";
import type { PrismaClient } from "@prisma/client";
import {
  ADMIN_WRAPPED_PATH,
  WRAPPED_PATH,
  WRAPPED_TITLE_MAX,
  rateLimitMessage,
  wrappedCard,
  type WrappedResponse,
} from "@rida/shared";
import { useRequestValidation } from "../http/validation";
import { adminOnly, requireAdmin, requireAuth } from "../middleware/auth";
import { boolean, empty, noInput, object, text } from "../http/schemas";
import { limiter } from "../rateLimit/limiter";
import { RULES } from "../rateLimit/rules";
import { config } from "../config";
import { WrappedSettingError, onWrappedSettingChange, readWrappedSetting, setWrappedSetting, wrappedSettingsView } from "../services/wrapped/settings";
import { wrappedStoryFor } from "../services/wrapped/story";
import { renderWrappedCard, riderOfCardToken, wrappedCardToken } from "../services/wrapped/card";

/**
 * CampusRide Wrapped (services/wrapped).
 *
 * - GET /me/wrapped: the signed-in rider's own story and share links, or
 *   { enabled: false } while Wrapped is off. Riders only.
 * - GET /wrapped/:token/card.png: PUBLIC, the share card. The token is the
 *   credential (services/wrapped/card.ts).
 * - GET /w/:token: PUBLIC, a page showing the card, whose link preview (Open
 *   Graph) is the card: Android shares this link.
 * - Admin Settings: read and set the switch, the period end and the title.
 */

const SCHEMAS = {
  mine: noInput,
  // Unknown query fields (a chat app's ?fbclid=…) are dropped, not refused (http/validation.ts).
  token: { params: object({ token: text(80, { nonEmpty: true }) }, ["token"]), querystring: empty },
  admin: noInput,
  setAdmin: {
    body: object(
      { enabled: boolean, periodEnd: text(40, { nullable: true }), title: text(WRAPPED_TITLE_MAX, { nonEmpty: true }) },
      ["enabled", "periodEnd", "title"],
    ),
  },
};

const PNG_TTL_MS = 60 * 60 * 1000;
const PNG_MAX = 100;
const pngs = new Map<string, { at: number; png: Buffer }>();
onWrappedSettingChange(() => pngs.clear());

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function wrappedLinks(riderId: string) {
  const token = wrappedCardToken(riderId);
  return { imageUrl: `${config.publicBaseUrl}/wrapped/${token}/card.png`, pageUrl: `${config.publicBaseUrl}/w/${token}` };
}

export function registerWrappedRoutes(app: FastifyInstance, prisma: PrismaClient): void {
  useRequestValidation(app);

  app.get(WRAPPED_PATH, { onRequest: requireAuth, schema: SCHEMAS.mine }, async (request, reply) => {
    if (request.user?.role !== "RIDER") return reply.code(403).send({ error: "Rider role required" });
    const setting = await readWrappedSetting(prisma);
    reply.header("cache-control", "no-store");
    if (!setting.enabled) return reply.send({ enabled: false } satisfies WrappedResponse);
    const riderId = request.user.userId;
    const story = await wrappedStoryFor(prisma, riderId);
    return reply.send({
      enabled: true,
      title: setting.title,
      story,
      share: story ? wrappedLinks(riderId) : null,
    } satisfies WrappedResponse);
  });

  /** The card for a public link, or why not (a status and a message). */
  async function cardFor(token: string): Promise<{ png: Buffer; firstName: string; title: string } | { status: number; message: string; retryAfter?: number }> {
    const riderId = riderOfCardToken(token);
    if (!riderId) return { status: 404, message: "This link isn't valid." };
    const allowed = await limiter.consume([{ rule: RULES.wrappedLink, subject: token }]);
    if (!allowed.ok) {
      const seconds = Math.max(1, Math.ceil(allowed.retryAfterMs / 1000));
      return { status: 429, message: rateLimitMessage(seconds), retryAfter: seconds };
    }
    const setting = await readWrappedSetting(prisma);
    if (!setting.enabled) return { status: 404, message: "CampusRide Wrapped isn't available right now." };
    const story = await wrappedStoryFor(prisma, riderId);
    if (!story) return { status: 404, message: "This link isn't valid." };
    let kept = pngs.get(token);
    if (!kept || Date.now() - kept.at > PNG_TTL_MS) {
      kept = { at: Date.now(), png: await renderWrappedCard(wrappedCard(story, setting.title)) };
      pngs.delete(token);
      pngs.set(token, kept);
      if (pngs.size > PNG_MAX) pngs.delete(pngs.keys().next().value!);
    }
    return { png: kept.png, firstName: story.firstName, title: setting.title };
  }

  function sendPage(reply: FastifyReply, status: number, title: string, body: string, head = "") {
    return reply
      .code(status)
      .header("content-type", "text/html; charset=utf-8")
      .header("cache-control", "no-store")
      .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${head}
<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px 16px;box-sizing:border-box;font-family:-apple-system,system-ui,Segoe UI,Roboto,sans-serif;background:#0e0a24;color:#fff;text-align:center}
img{width:100%;max-width:420px;height:auto;border-radius:24px;box-shadow:0 20px 60px rgba(0,0,0,.45)}
a.cta{display:inline-block;padding:14px 24px;border-radius:999px;background:#fff;color:#0e0a24;font-weight:700;text-decoration:none}
p{margin:0;opacity:.8;max-width:420px}</style></head><body>${body}</body></html>`);
  }

  app.get("/wrapped/:token/card.png", { schema: SCHEMAS.token }, async (request, reply) => {
    const { token } = request.params as { token: string };
    const card = await cardFor(token);
    if ("status" in card) {
      if (card.retryAfter) reply.header("retry-after", String(card.retryAfter));
      return reply.code(card.status).header("cache-control", "no-store").send({ error: card.message });
    }
    return reply.header("content-type", "image/png").header("cache-control", "public, max-age=3600").send(card.png);
  });

  app.get("/w/:token", { schema: SCHEMAS.token }, async (request, reply) => {
    const { token } = request.params as { token: string };
    const card = await cardFor(token);
    if ("status" in card) {
      if (card.retryAfter) reply.header("retry-after", String(card.retryAfter));
      return sendPage(reply, card.status, "CampusRide Wrapped", `<p>${escapeHtml(card.message)}</p><a class="cta" href="https://campusride.app">campusride.app</a>`);
    }
    const imageUrl = `${config.publicBaseUrl}/wrapped/${token}/card.png`;
    const title = card.firstName ? `${card.firstName}'s CampusRide Wrapped` : "CampusRide Wrapped";
    const description = `${card.title}: my ride story on CampusRide.`;
    const head = [
      `<meta property="og:type" content="website">`,
      `<meta property="og:title" content="${escapeHtml(title)}">`,
      `<meta property="og:description" content="${escapeHtml(description)}">`,
      `<meta property="og:image" content="${escapeHtml(imageUrl)}">`,
      `<meta property="og:image:type" content="image/png">`,
      `<meta property="og:image:width" content="1080">`,
      `<meta property="og:image:height" content="1920">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<meta name="twitter:image" content="${escapeHtml(imageUrl)}">`,
      `<meta name="robots" content="noindex">`,
    ].join("");
    return sendPage(
      reply,
      200,
      title,
      `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(title)}"><p>Press and hold the picture to save it.</p><a class="cta" href="https://campusride.app/get">Get CampusRide</a>`,
      head,
    );
  });

  // ─── Admin Settings ─────────────────────────────────────────────────────

  app.get(ADMIN_WRAPPED_PATH, { onRequest: [requireAuth, adminOnly], schema: SCHEMAS.admin }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    return reply.send({ settings: await wrappedSettingsView(prisma) });
  });

  /** Body `{ enabled, periodEnd (ISO or null), title }`. Audit-logged ("wrapped.settings"). */
  app.put(ADMIN_WRAPPED_PATH, { onRequest: [requireAuth, adminOnly], schema: SCHEMAS.setAdmin }, async (request, reply) => {
    if (!(await requireAdmin(request, reply))) return;
    const body = request.body as { enabled: boolean; periodEnd: string | null; title: string };
    try {
      await setWrappedSetting(prisma, request.user!.userId, body);
    } catch (err) {
      if (err instanceof WrappedSettingError) return reply.code(400).send({ error: err.message });
      throw err;
    }
    request.log.info({ event: "wrapped_settings_changed", actor: request.user!.userId, enabled: body.enabled }, "Wrapped settings changed");
    return reply.send({ settings: await wrappedSettingsView(prisma) });
  });
}
