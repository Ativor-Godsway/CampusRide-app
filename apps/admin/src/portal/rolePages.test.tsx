// @vitest-environment jsdom
/**
 * Every page in the sidebar, opened by every role (ADMIN, FINANCE, INVESTOR):
 *
 * - it asks only for routes that role may use (a finance or investor page
 *   never calls an /admin route: the server would refuse it), and
 * - nobody is signed out, even when the server answers 403 ("not allowed")
 *   or a 401 that isn't "this session is over".
 *
 * The pages render against a fake API that refuses everything, so this
 * checks what each page requests and how the site reacts, not the numbers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../App";
import { AuthProvider } from "../auth";
import { navForRole, type SiteRole } from "../shell/nav";

vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

const STORAGE_KEY = "campusride.admin.session";
const PORTAL_TOKEN = `crp_${"a".repeat(64)}`;

function session(role: SiteRole) {
  return role === "ADMIN"
    ? { user: { id: "a1", name: "Ama Admin", phone: "", role }, accessToken: "admin.jwt.token", refreshToken: "r1", renewedAt: Date.now() }
    : { user: { id: "p1", name: role === "FINANCE" ? "Bill" : "Isaac", phone: "", role }, accessToken: PORTAL_TOKEN, kind: "portal", renewedAt: Date.now() };
}

/** The routes a role's pages may call (the server enforces the same: authorization.test.ts). */
function allowed(role: SiteRole, method: string, path: string): boolean {
  if (role === "ADMIN") return true;
  if (path === "/activity/page-view" || path.startsWith("/portal/")) return true;
  if (role === "FINANCE") return path.startsWith("/finance/");
  return path.startsWith("/investor/") || (method === "GET" && path.startsWith("/finance/"));
}

type Answer = { status: number; body?: unknown };

async function visit(role: SiteRole, path: string, answer: Answer) {
  localStorage.clear();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session(role)));
  window.history.replaceState(null, "", path);
  const calls: Array<{ method: string; path: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
      calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: url.pathname });
      return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status });
    }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(createElement(AuthProvider, null, createElement(App)));
  });
  // Lazy pages load, then fetch; give them a moment.
  for (let i = 0; i < 20 && !calls.some((c) => c.path !== "/activity/page-view"); i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  const signedIn = localStorage.getItem(STORAGE_KEY) !== null && !container.textContent?.includes("Sign in with");
  const currentPath = window.location.pathname;
  await act(async () => root!.unmount());
  container.remove();
  return { calls, signedIn, currentPath };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const ROLES: SiteRole[] = ["ADMIN", "FINANCE", "INVESTOR"];

describe("every sidebar page, every role", () => {
  for (const role of ROLES) {
    for (const item of navForRole(role).filter((n) => !n.hidden)) {
      it(`${role} on ${item.path}: asks only for its own routes, and stays signed in when refused (403)`, async () => {
        const r = await visit(role, item.path, { status: 403, body: { error: "Your account can't open this", code: "ROLE_NOT_ALLOWED" } });
        expect(r.signedIn, `${role} ${item.path} signed out`).toBe(true);
        expect(r.currentPath).toBe(item.path);
        const data = r.calls.filter((c) => c.path !== "/activity/page-view");
        expect(data.length, `${role} ${item.path} made no request`).toBeGreaterThan(0);
        for (const c of r.calls) expect(allowed(role, c.method, c.path), `${role} ${item.path} called ${c.method} ${c.path}`).toBe(true);
      });
    }
  }

  it("INVESTOR on Supply & demand reads the investor routes (refused bookings included)", async () => {
    const r = await visit("INVESTOR", "/supply", { status: 503 });
    const paths = r.calls.map((c) => c.path);
    expect(paths).toContain("/investor/supply-demand");
    expect(paths).toContain("/investor/refused-bookings");
    expect(paths.some((p) => p.startsWith("/admin/"))).toBe(false);
  });

  it("a 401 that isn't 'session over' (a portal token on the wrong route) doesn't sign anyone out", async () => {
    for (const role of ["FINANCE", "INVESTOR"] as const) {
      const r = await visit(role, navForRole(role)[0]!.path, { status: 401, body: { error: "Invalid or expired access token" } });
      expect(r.signedIn).toBe(true);
    }
  });

  it("the server saying the portal session is over does sign out", async () => {
    const r = await visit("INVESTOR", "/", { status: 401, body: { error: "Your session has ended.", code: "PORTAL_SESSION_ENDED" } });
    expect(r.signedIn).toBe(false);
  });
});
