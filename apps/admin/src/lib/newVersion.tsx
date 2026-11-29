import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "./router";
import { logDetail } from "./log";

/**
 * Open tabs pick up a new deploy by themselves, so nobody keeps running old
 * code for days (an old tab once signed people out after a session change).
 *
 * The site checks /version.json (written by each build) every few minutes,
 * when the tab comes back into view, and on each page change. When a newer
 * build is out, it reloads at a safe moment: on the next page change or
 * when the tab comes back into view, and only if nothing has been typed
 * since the last save or page change and no field is being edited (also at
 * once when the tab is in the background or a page has just opened). While it
 * waits, a small "Update" button lets the person reload themselves.
 */

const CHECK_EVERY_MS = 5 * 60_000;

/** The build this tab is running (vite define); "" in tests. */
function runningBuild(): string {
  return typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "";
}

/** The deployed build, or null when it can't be told (offline, dev server, a proxy page). */
export async function deployedBuild(fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const res = await fetcher(`/version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: unknown };
    return typeof body.build === "string" && body.build ? body.build : null;
  } catch {
    return null;
  }
}

/** True when it is safe to reload now: nothing typed and unsaved, no field being edited. */
export function safeToReload(dirty: boolean, active: Element | null): boolean {
  if (dirty) return false;
  if (!active) return true;
  const tag = active.tagName;
  return !(tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (active as HTMLElement).isContentEditable);
}

export function useNewVersion(reload: () => void = () => window.location.reload()): { ready: boolean; reloadNow: () => void } {
  const { path } = useRouter();
  const [ready, setReady] = useState(false);
  const dirty = useRef(false);
  const pending = useRef(false);
  const pageOpenedAt = useRef(Date.now());

  const tryReload = useCallback(() => {
    if (pending.current && safeToReload(dirty.current, document.activeElement)) reload();
  }, [reload]);

  const check = useCallback(async () => {
    const running = runningBuild();
    if (!running || import.meta.env.DEV) return;
    const deployed = await deployedBuild();
    if (deployed && deployed !== running) {
      if (!pending.current) logDetail(`[version] new build ${deployed} (running ${running})`);
      pending.current = true;
      setReady(true);
      // Nothing to lose right now: the tab is in the background, or a page has just opened.
      if (document.visibilityState === "hidden" || Date.now() - pageOpenedAt.current < 5_000) tryReload();
    }
  }, [tryReload]);

  // Typing marks unsaved work; a submit means it was saved.
  useEffect(() => {
    const onInput = () => (dirty.current = true);
    const onSubmit = () => (dirty.current = false);
    document.addEventListener("input", onInput, true);
    document.addEventListener("submit", onSubmit, true);
    return () => {
      document.removeEventListener("input", onInput, true);
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);

  // A page change: a safe moment (what was typed belonged to the last page).
  useEffect(() => {
    dirty.current = false;
    pageOpenedAt.current = Date.now();
    tryReload();
    void check();
  }, [path, tryReload, check]);

  useEffect(() => {
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      tryReload();
      void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check, tryReload]);

  return { ready, reloadNow: reload };
}

/** The small "Update" note shown while a new version waits for a safe moment. */
export function NewVersionNote() {
  const { ready, reloadNow } = useNewVersion();
  if (!ready) return null;
  return (
    <div className="new-version" role="status">
      <span>A new version of this site is ready.</span>
      <button type="button" className="text-button" onClick={reloadNow}>
        Update
      </button>
    </div>
  );
}
