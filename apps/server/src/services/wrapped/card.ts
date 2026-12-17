import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { WrappedCard } from "@rida/shared";
import { config } from "../../config";

/**
 * The Wrapped share card: a 1080×1920 PNG drawn here (satori lays it out as
 * SVG, resvg paints it), so the rider app needs no new native module to share
 * a picture. Its content is wrappedCard() (@rida/shared): never money, home,
 * pickups, phone, surname or anyone else.
 *
 * The link is `<riderId>.<signature>`: the signature (an HMAC under the JWT
 * secret) makes it unguessable and unforgeable, and needs no table. A user id
 * alone says nothing about anyone. Changing JWT_SECRET breaks old links.
 */

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1920;
const SIDE = 72;
const TOP = 90;
const BOTTOM = 80;

const TOKEN_PATTERN = /^([a-z0-9]{10,40})\.([A-Za-z0-9_-]{22})$/;

function signature(riderId: string): string {
  return createHmac("sha256", config.jwtSecret || "campusride-dev-wrapped")
    .update(`wrapped-card:v1:${riderId}`)
    .digest("base64url")
    .slice(0, 22);
}

export function wrappedCardToken(riderId: string): string {
  return `${riderId}.${signature(riderId)}`;
}

/** The rider a token is for, or null when it isn't one of ours. */
export function riderOfCardToken(token: string): string | null {
  const m = TOKEN_PATTERN.exec(token);
  if (!m) return null;
  const expected = Buffer.from(signature(m[1]!));
  const given = Buffer.from(m[2]!);
  return expected.length === given.length && timingSafeEqual(expected, given) ? m[1]! : null;
}

// ─── Files (fonts, art) from the repository ────────────────────────────────

/** packages/mobile-shared/assets, found upwards from here (works from src/ and dist/). */
function assetsDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(dir, "packages", "mobile-shared", "assets");
    if (existsSync(path.join(candidate, "wrapped"))) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error("Wrapped assets not found (packages/mobile-shared/assets/wrapped)");
}

let files: { fonts: { name: string; data: Buffer; weight: 700 | 800 }[]; art: Map<string, string>; logo: string } | null = null;

function loadFiles() {
  if (files) return files;
  const dir = assetsDir();
  const font = (file: string) => readFileSync(path.join(dir, "fonts", file));
  const dataUri = (file: string) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  files = {
    fonts: [
      { name: "Display", data: font("BricolageGrotesque_800ExtraBold.ttf"), weight: 800 },
      { name: "Figtree", data: font("Figtree_700Bold.ttf"), weight: 700 },
      { name: "Figtree", data: font("Figtree_800ExtraBold.ttf"), weight: 800 },
    ],
    art: new Map(),
    logo: dataUri(path.join(dir, "illustrations", "logo-mark@3x.png")),
  };
  return files;
}

function artUri(name: string): string {
  const f = loadFiles();
  const kept = f.art.get(name);
  if (kept) return kept;
  const uri = `data:image/png;base64,${readFileSync(path.join(assetsDir(), "wrapped", "png", `${name}.png`)).toString("base64")}`;
  f.art.set(name, uri);
  return uri;
}

// ─── Layout ─────────────────────────────────────────────────────────────────

type Node = { type: string; props: Record<string, unknown> & { style?: Record<string, unknown>; children?: unknown } };

const div = (style: Record<string, unknown>, ...children: unknown[]): Node => ({
  type: "div",
  props: { style: { display: "flex", ...style }, children: children.length === 1 ? children[0] : children },
});
const img = (src: string, width: number, height: number, style: Record<string, unknown> = {}): Node => ({
  type: "img",
  props: { src, width, height, style },
});

/** Long names get smaller type so a tile never overflows. */
function valueSize(value: string): number {
  if (value.length <= 4) return 96;
  if (value.length <= 12) return 60;
  if (value.length <= 20) return 48;
  return 40;
}

export function cardTree(card: WrappedCard): Node {
  const { palette } = card;
  const ink = palette.ink;
  const tiles = card.tiles.map((t) =>
    div(
      {
        flexDirection: "column",
        justifyContent: "center",
        flex: 1,
        minWidth: 0,
        minHeight: 240,
        padding: "28px 30px",
        borderRadius: 44,
        backgroundColor: "rgba(255,255,255,0.16)",
        border: "2px solid rgba(255,255,255,0.28)",
      },
      div({ fontFamily: "Display", fontSize: valueSize(t.value), lineHeight: 1.02, color: ink }, t.value),
      div({ fontFamily: "Figtree", fontWeight: 700, fontSize: 28, marginTop: 14, color: ink, opacity: 0.82, textTransform: "uppercase", letterSpacing: 2 }, t.label),
    ),
  );
  const typeSize = card.riderType.length > 16 ? 120 : 144;
  // Satori counts padding outside a fixed width, so the content sits in a
  // frame of its own size instead of a padded root.
  const frame = div(
    {
      position: "absolute",
      top: 0,
      left: 0,
      width: CARD_WIDTH - 2 * SIDE,
      height: CARD_HEIGHT - TOP - BOTTOM,
      marginTop: TOP,
      marginLeft: SIDE,
      flexDirection: "column",
      alignItems: "center",
    },
    div({ fontFamily: "Figtree", fontWeight: 800, fontSize: 34, letterSpacing: 3, textTransform: "uppercase", opacity: 0.9 }, card.header),
    img(artUri(card.art), 700, 700, { marginTop: 24 }),
    div(
      { fontFamily: "Display", fontSize: typeSize, lineHeight: 0.98, textAlign: "center", justifyContent: "center", letterSpacing: -2, width: "100%" },
      card.riderType,
    ),
    div(
      {
        marginTop: 34,
        padding: "16px 38px",
        borderRadius: 999,
        backgroundColor: "rgba(0,0,0,0.22)",
        fontFamily: "Figtree",
        fontWeight: 800,
        fontSize: 42,
      },
      card.timeType,
    ),
    div({ flex: 1 }),
    div({ flexDirection: "row", gap: 24, width: "100%" }, ...tiles),
    div({ flex: 1 }),
    div({ fontFamily: "Display", fontSize: 60, letterSpacing: -1 }, card.byline),
    div(
      { flexDirection: "row", alignItems: "center", marginTop: 28, opacity: 0.92 },
      img(loadFiles().logo, 56, 56, { borderRadius: 14, marginRight: 18 }),
      div({ fontFamily: "Figtree", fontWeight: 800, fontSize: 38 }, card.footer),
    ),
  );
  return div(
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      position: "relative",
      backgroundImage: `linear-gradient(160deg, ${palette.from} 0%, ${palette.to} 100%)`,
      color: ink,
    },
    // Soft circles of light behind the art.
    div({ position: "absolute", top: 220, left: -240, width: 820, height: 820, borderRadius: 820, backgroundColor: "rgba(255,255,255,0.10)" }),
    div({ position: "absolute", top: 80, left: 700, width: 640, height: 640, borderRadius: 640, backgroundColor: "rgba(255,255,255,0.08)" }),
    div({ position: "absolute", top: 1500, left: 640, width: 700, height: 700, borderRadius: 700, backgroundColor: "rgba(0,0,0,0.07)" }),
    frame,
  );
}

type Satori = (node: unknown, options: { width: number; height: number; fonts: { name: string; data: Buffer; weight: 700 | 800; style: "normal" }[] }) => Promise<string>;
let satori: Satori | null = null;

/** satori ships ESM and CommonJS; loaded on first use so the server starts without it. */
async function loadSatori(): Promise<Satori> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- the CommonJS build, from the TS CommonJS output
  satori ??= (require("satori") as { default: Satori }).default;
  return satori;
}

/** The card as a PNG. */
export async function renderWrappedCard(card: WrappedCard): Promise<Buffer> {
  const render = await loadSatori();
  const svg = await render(cardTree(card), {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts: loadFiles().fonts.map((f) => ({ ...f, style: "normal" as const })),
  });
  return new Resvg(svg, { fitTo: { mode: "width", value: CARD_WIDTH }, font: { loadSystemFonts: false } }).render().asPng();
}
