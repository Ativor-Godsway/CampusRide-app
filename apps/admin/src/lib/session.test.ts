/**
 * The site ends a session only when the server says the sign-in is over.
 * Offline, a deploy's error page, too many tries, or a renewal another tab
 * already did never sign anyone out.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepSessionAlive, setSessionHooks } from "../api";

vi.spyOn(console, "warn").mockImplementation(() => {});

function hooks(stored: { accessToken: string; refreshToken: string }) {
  const state = { ...stored, ended: null as string | null, renewed: 0 };
  setSessionHooks({
    current: () => ({ accessToken: state.accessToken, refreshToken: state.refreshToken }),
    onRenewed: (t) => {
      state.accessToken = t.accessToken;
      state.refreshToken = t.refreshToken;
      state.renewed += 1;
    },
    onEnded: (message) => {
      state.ended = message;
    },
  });
  return state;
}

function answer(status: number, body: string, type = "application/json") {
  return vi.fn(async () => new Response(body, { status, headers: { "content-type": type } }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  setSessionHooks(null);
});

describe("renewing the session", () => {
  it("renews and keeps the new tokens", async () => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    vi.stubGlobal("fetch", answer(200, JSON.stringify({ accessToken: "a2", refreshToken: "r2", sessionExpiresAt: "2026-12-19T00:00:00Z" })));
    await keepSessionAlive();
    expect(s).toMatchObject({ accessToken: "a2", refreshToken: "r2", ended: null });
  });

  it.each([
    ["a deploy's HTML error page", 502, "<html>Bad gateway</html>", "text/html"],
    ["the server restarting", 503, "", "text/plain"],
    ["too many tries", 429, JSON.stringify({ error: "Too many", retryAfterSeconds: 30 }), "application/json"],
    ["a bad request", 400, JSON.stringify({ error: "refreshToken is required" }), "application/json"],
  ])("%s: stays signed in", async (_name, status, body, type) => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    vi.stubGlobal("fetch", answer(status, body, type));
    await keepSessionAlive();
    expect(s.ended).toBeNull();
    expect(s.refreshToken).toBe("r1");
  });

  it("offline (no answer, e.g. after the laptop sleeps): stays signed in, and the retry later works", async () => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await keepSessionAlive();
    expect(s.ended).toBeNull();
    // Back online: the same (old) token is retried; the server honours it.
    vi.stubGlobal("fetch", answer(200, JSON.stringify({ accessToken: "a2", refreshToken: "r2" })));
    await keepSessionAlive();
    expect(s).toMatchObject({ refreshToken: "r2", ended: null });
  });

  it("the server saying the sign-in is over: signed out, with one calm line", async () => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    vi.stubGlobal("fetch", answer(401, JSON.stringify({ error: "Invalid refresh token", code: "SESSION_ENDED" })));
    await keepSessionAlive();
    expect(s.ended).toBe("Please sign in again.");
  });

  it("renewals take turns through the browser's lock (one tab at a time), and the waiting one uses the new tokens", async () => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    // A stand-in for navigator.locks: one holder at a time, in order.
    let queue: Promise<unknown> = Promise.resolve();
    const lockNames: string[] = [];
    vi.stubGlobal("navigator", {
      locks: {
        request: <T,>(name: string, cb: () => Promise<T>) => {
          lockNames.push(name);
          const run = queue.then(cb);
          queue = run.catch(() => undefined);
          return run;
        },
      },
    });
    let n = 1;
    const fetcher = vi.fn(async () => {
      n += 1;
      return new Response(JSON.stringify({ accessToken: `a${n}`, refreshToken: `r${n}` }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);
    await keepSessionAlive();
    expect(lockNames).toEqual(["campusride.admin.renew"]);
    expect(s).toMatchObject({ refreshToken: "r2", ended: null });
  });

  it("two tabs: if another tab renewed meanwhile, its tokens are used, not a sign-out", async () => {
    const s = hooks({ accessToken: "a1", refreshToken: "r1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        // The other tab renewed while this request was on its way.
        s.accessToken = "a9";
        s.refreshToken = "r9";
        return new Response(JSON.stringify({ code: "SESSION_ENDED" }), { status: 401 });
      }),
    );
    await keepSessionAlive();
    expect(s.ended).toBeNull();
    expect(s.refreshToken).toBe("r9");
  });
});
