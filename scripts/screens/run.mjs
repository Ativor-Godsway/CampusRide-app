#!/usr/bin/env node
/* global window, document, getComputedStyle -- inside page.evaluate(), which runs in the browser */
/**
 * Screenshots of the rider and driver apps without a phone:
 *
 *   npm run screens -- pr-03                 every scene, both apps
 *   npm run screens -- pr-03 --app driver    one app
 *   npm run screens -- pr-03 --only home,trip
 *   npm run screens -- pr-03 --only "wrapped-*"   (a trailing * matches the start of a name)
 *   npm run screens -- pr-03 --out ~/somewhere
 *   npm run screens -- pr-03 --device se     another phone size (see DEVICES)
 *   npm run screens -- web --map-art         draw the real Legon roads instead of a grey box
 *
 * PNGs (390 px wide, 2x) go to ~/Desktop/CampusRide UI audit/pr-screens/<name>/
 * unless --out says otherwise. They are NOT committed.
 *
 * How: the apps' real screens (and root layouts) are bundled with esbuild
 * for react-native-web, with small stand-ins for what only exists on a phone
 * (scripts/screens/stubs: maps become a grey box, the bottom sheet a plain
 * panel, no native modules) and a fake server with made-up data
 * (scripts/screens/harness). Headless Chrome renders each scene.
 *
 * It is a picture of the layout, type and colour, not a phone: native
 * shadows, the keyboard, gestures and maps look different on a device.
 *
 * Its own tools (react-native-web, esbuild, puppeteer-core) install once into
 * node_modules/.cache/campusride-screens, outside the workspaces, so the
 * apps' dependencies, the lockfile and the update fingerprint never change.
 * It uses the Chrome already on this Mac (or CHROME_PATH).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CACHE = path.join(ROOT, "node_modules/.cache/campusride-screens");
const APPS = ["rider", "driver"];

// ─── Arguments ───────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
/** Flags that take no value, so the word after one can be the folder name. */
const SWITCHES = ["--map-art"];
const name = args.find(
  (a, i) => !a.startsWith("--") && !(args[i - 1]?.startsWith("--") && !SWITCHES.includes(args[i - 1])),
);
if (!name) {
  console.error(
    "Usage: npm run screens -- <folder name, e.g. pr-03> [--app rider|driver] [--only a,b] [--out dir] [--map-art]",
  );
  process.exit(1);
}
const apps = flag("app") ? [flag("app")] : APPS;
for (const app of apps) {
  if (!APPS.includes(app)) {
    console.error(`--app must be one of: ${APPS.join(", ")}`);
    process.exit(1);
  }
}
/**
 * Phone sizes in points, with their status bar and home indicator. The
 * default is an iPhone 15; the others check small and large screens.
 */
const DEVICES = {
  iphone: { width: 390, height: 844, insets: { top: 47, bottom: 34 } },
  se: { width: 375, height: 667, insets: { top: 20, bottom: 0 } },
  promax: { width: 430, height: 932, insets: { top: 59, bottom: 34 } },
  "android-small": { width: 360, height: 640, insets: { top: 24, bottom: 0 } },
};
const deviceName = flag("device") ?? "iphone";
const device = DEVICES[deviceName];
if (!device) {
  console.error(`--device must be one of: ${Object.keys(DEVICES).join(", ")}`);
  process.exit(1);
}
/** --map-art: draw the roads around Legon (stubs/maps.tsx) instead of a grey box. */
const mapArt = args.includes("--map-art");
const only = flag("only")
  ?.split(",")
  .map((s) => s.trim());
const outRoot =
  flag("out")?.replace(/^~(?=$|\/)/, homedir()) ??
  path.join(homedir(), "Desktop/CampusRide UI audit/pr-screens");
const outDir = path.join(outRoot, name);

// ─── Tools, installed once ───────────────────────────────────────────────────

/** React must be the apps' own version; the rest are this script's. */
const reactVersion = JSON.parse(readFileSync(path.join(ROOT, "apps/rider/package.json"), "utf8"))
  .dependencies.react;
const TOOLS = {
  react: reactVersion,
  "react-dom": reactVersion,
  "react-native-web": "0.21.2",
  esbuild: "0.28.2",
  "puppeteer-core": "24.43.1",
};

function ensureTools() {
  const stamp = path.join(CACHE, "tools.json");
  const wanted = JSON.stringify(TOOLS);
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted) return;
  console.log("Installing the screenshot tools (once)…");
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(
    path.join(CACHE, "package.json"),
    JSON.stringify({ name: "campusride-screens", private: true }),
  );
  execFileSync(
    "npm",
    [
      "install",
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      ...Object.entries(TOOLS).map(([pkg, v]) => `${pkg}@${v}`),
    ],
    { cwd: CACHE, stdio: "inherit" },
  );
  writeFileSync(stamp, wanted);
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    console.error("No Chrome found. Install Google Chrome, or set CHROME_PATH.");
    process.exit(1);
  }
  return found;
}

// ─── Build ───────────────────────────────────────────────────────────────────

async function build(app) {
  const { buildBundle } = await import(pathToFileURL(path.join(HERE, "build.mjs")).href);
  const dir = path.join(CACHE, "build", app);
  await buildBundle({ app, root: ROOT, cache: CACHE, outDir: dir });
  return dir;
}

// ─── Capture ─────────────────────────────────────────────────────────────────

const WIDTH = device.width;
const HEIGHT = device.height;

/** The element with this accessibility label, test id, or else this visible text. */
async function find(tab, label) {
  const byLabel = await tab.$(`[aria-label=${JSON.stringify(label)}]`);
  if (byLabel) return byLabel;
  const byTestId = await tab.$(`[data-testid=${JSON.stringify(label)}]`);
  if (byTestId) return byTestId;
  return tab.waitForSelector(`::-p-text(${label})`, { timeout: 5_000 });
}

/** A scene step (harness/core.tsx, Step): press, type, or wait. */
async function runStep(tab, step) {
  if ("wait" in step) {
    await new Promise((r) => setTimeout(r, step.wait));
  } else if ("press" in step) {
    await (await find(tab, step.press)).click();
    await new Promise((r) => setTimeout(r, 500));
  } else if ("type" in step) {
    const field = await find(tab, step.type);
    await field.focus();
    await tab.keyboard.type(step.text, { delay: 30 });
    await new Promise((r) => setTimeout(r, 300));
  }
}

async function capture(browser, app, dir) {
  const index = pathToFileURL(path.join(dir, "index.html")).href;
  // The scene list: index.html with no scene named renders nothing.
  const lister = await browser.newPage();
  const loadErrors = [];
  lister.on("pageerror", (err) => loadErrors.push(String(err)));
  await lister.goto(index, { waitUntil: "load" });
  const scenes = await lister.evaluate(() => window.__screens?.list() ?? null);
  await lister.close();
  if (!scenes) {
    throw new Error(
      `The ${app} bundle failed to start:\n  ${loadErrors.join("\n  ") || "(no error reported)"}`,
    );
  }

  const results = [];
  for (const scene of scenes) {
    // "wrapped-*" matches every scene whose name starts with "wrapped-".
    if (only && !only.some((o) => (o.endsWith("*") ? scene.name.startsWith(o.slice(0, -1)) : o === scene.name))) continue;
    // A page can die when the machine is busy ("detached Frame"): try once more.
    try {
      results.push(await captureScene(browser, app, index, scene));
    } catch (err) {
      console.log(`  … ${scene.name}: ${String(err).split("\n")[0]}; trying again`);
      results.push(await captureScene(browser, app, index, scene));
    }
  }
  return results;
}

/** One scene: open it, run its steps, screenshot it. */
async function captureScene(browser, app, index, scene) {
  const errors = [];
  const tab = await browser.newPage();
  tab.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error" || text.startsWith("[screens]")) errors.push(text);
  });
  tab.on("pageerror", (err) => errors.push(String(err)));
  await tab.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 2 });
  // Read by stubs/safe-area-context.tsx and stubs/maps.tsx before the bundle runs.
  await tab.evaluateOnNewDocument(
    (d, art) => {
      window.__screensDevice = d;
      window.__screensMapArt = art;
    },
    device,
    mapArt,
  );
  await tab.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await tab.goto(`${index}#${scene.name}`, { waitUntil: "load" });
  await tab
    .waitForFunction(() => window.__screens?.ready === true, { timeout: 20_000 })
    .catch(() => {
      errors.push("[screens] timed out waiting for the scene to settle");
    });
  await tab.evaluate(() => document.fonts.ready);

  for (const step of scene.steps ?? []) {
    try {
      await runStep(tab, step);
    } catch (err) {
      errors.push(`[screens] step ${JSON.stringify(step)} failed: ${String(err).split("\n")[0]}`);
    }
  }
  if (scene.steps?.length) await new Promise((r) => setTimeout(r, 800));

  if (scene.full) {
    // Grow the window until the longest scroll view shows all its content.
    for (let i = 0; i < 3; i++) {
      const extra = await tab.evaluate(() => {
        let most = 0;
        for (const el of document.querySelectorAll("*")) {
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowY))
            most = Math.max(most, el.scrollHeight - el.clientHeight);
        }
        return most;
      });
      if (extra <= 1) break;
      const { height } = tab.viewport();
      await tab.setViewport({ width: WIDTH, height: height + extra, deviceScaleFactor: 2 });
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  const suffix = deviceName === "iphone" ? "" : `-${deviceName}`;
  const file = path.join(outDir, `${app}-${scene.name}${suffix}.png`);
  await tab.screenshot({ path: file });
  await tab.close();
  return { file, scene, errors: [...errors] };
}

// ─── Main ────────────────────────────────────────────────────────────────────

ensureTools();
const chrome = findChrome();
mkdirSync(outDir, { recursive: true });

const puppeteer = (
  await import(
    pathToFileURL(
      path.join(CACHE, "node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js"),
    ).href
  )
).default;
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ["--allow-file-access-from-files", "--hide-scrollbars", "--font-render-hinting=none"],
});

let failed = false;
try {
  for (const app of apps) {
    console.log(`\n${app}: building…`);
    const dir = await build(app);
    const results = await capture(browser, app, dir);
    for (const { file, scene, errors } of results) {
      const said = mapArt ? scene.note?.replace("map: grey box", "map: drawn") : scene.note;
      const note = said ? `  (${said})` : "";
      console.log(`  ✓ ${path.basename(file)}${note}`);
      for (const e of errors) console.log(`      ! ${e.split("\n")[0].slice(0, 300)}`);
      if (errors.some((e) => !e.startsWith("[screens]"))) failed = true;
    }
  }
} finally {
  await browser.close();
}

const saved = readdirSync(outDir).filter((f) => f.endsWith(".png")).length;
console.log(`\n${saved} screenshot(s) in ${outDir}`);
if (failed) {
  console.log("Some scenes logged errors (above); their screenshots may be incomplete.");
  process.exitCode = 1;
}
