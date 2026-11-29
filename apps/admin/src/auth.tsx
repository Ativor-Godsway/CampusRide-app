import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepSessionAlive, logout, portalLogout, setSessionHooks, type AuthUser } from "./api";

/**
 * Session state for the admin app.
 *
 * The server decides how long a session lasts: 30 days from its last use,
 * renewed on every use, for admins and portal users alike. Sign out, "Sign
 * out everywhere" (Settings), a password reset or a turned-off account end
 * it at once. An admin holds a 10-minute access token renewed with a
 * single-use refresh token: this page renews it in the background while
 * someone is clicking or typing (every RENEW_WHILE_ACTIVE_MS of activity),
 * and after a pause the next request renews it. A portal session is renewed
 * by the server on each request.
 *
 * Every tab of the site shares one session (localStorage, kept in step by
 * `storage` events), so a new tab stays signed in, and renewals are taken one
 * tab at a time (api.ts) so two tabs never present the same refresh token.
 */

export interface Session {
  user: AuthUser;
  accessToken: string;
  refreshToken?: string;
  /** Admins: when the session ends if it isn't used again (ISO; moved ahead on each renewal). */
  sessionExpiresAt?: string;
  /** When the tokens were last renewed (epoch ms); the background renewal counts from it. */
  renewedAt?: number;
  /** How this session began, shown under the admin's name. */
  signedInWith?: "passkey" | "code" | "password";
  /**
   * "portal": the finance person or the investor (phone + password). The
   * access token is the portal session itself ("crp_…"); the server renews
   * it on each request and ends it after 30 days unused.
   */
  kind?: "admin" | "portal";
}

/** A session this site may use: an admin's, or a finance / investor portal session. */
export function usableSession(s: Session | null | undefined): boolean {
  if (!s?.accessToken || !s.user) return false;
  if (s.kind === "portal") return (s.user.role === "FINANCE" || s.user.role === "INVESTOR") && s.accessToken.startsWith("crp_");
  return s.user.role === "ADMIN";
}

interface AuthContextValue {
  session: Session | null;
  /** The short line the sign-in page shows after a sign-out ("Please sign in again."). */
  endedReason: string | null;
  signIn: (session: Session) => void;
  signOut: (reason?: string) => void;
}

const STORAGE_KEY = "campusride.admin.session";
/** The last click or key press in any tab (epoch ms). */
const ACTIVITY_KEY = "campusride.admin.activity";
/** While active, an admin's tokens are renewed once they are this old (the access token lasts 10 minutes). */
const RENEW_WHILE_ACTIVE_MS = 10 * 60_000;
/** How often the page checks whether to renew. */
const CHECK_MS = 60_000;
/** Activity is written to storage at most this often. */
const ACTIVITY_WRITE_MS = 15_000;

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    // Defensive: only an admin or portal session is usable here regardless of
    // what is sitting in storage, and never an admin one past its end.
    if (!usableSession(parsed)) return null;
    if (parsed.kind !== "portal" && parsed.sessionExpiresAt && Date.parse(parsed.sessionExpiresAt) <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function store(session: Session | null): void {
  try {
    if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private mode / blocked storage: the in-memory session still works for
    // this tab, which is all the app needs.
  }
}

/** The last activity in any tab; 0 when none is recorded. */
function lastActivity(): number {
  try {
    return Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
  } catch {
    return 0;
  }
}

function recordActivity(at: number): void {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    // As above.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(readStoredSession);
  const [endedReason, setEndedReason] = useState<string | null>(null);
  const latest = useRef(session);
  latest.current = session;

  const update = useCallback((next: Session | null) => {
    latest.current = next;
    setSession(next);
    store(next);
  }, []);

  const signIn = useCallback(
    (next: Session) => {
      setEndedReason(null);
      recordActivity(Date.now());
      update({ ...next, renewedAt: Date.now() });
    },
    [update],
  );

  /**
   * The person pressed Sign out (or signed out everywhere): ends this
   * browser's sign-in on the server too, and only this one. This is the only
   * place the site ends a session by itself; everything else waits for the
   * server to say the sign-in is over (api.ts).
   */
  const signOut = useCallback(
    (message?: string) => {
      const refreshToken = latest.current?.refreshToken;
      const portalToken = latest.current?.kind === "portal" ? latest.current.accessToken : null;
      update(null);
      setEndedReason(message ?? "You're signed out.");
      if (refreshToken) void logout(refreshToken);
      if (portalToken) void portalLogout(portalToken);
    },
    [update],
  );

  // Another tab signed in, renewed or signed out: follow it.
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      const next = readStoredSession();
      latest.current = next;
      setSession(next);
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Let the API client renew the access token, and end the session when the
  // server won't. `current` reads storage, where another tab may have renewed.
  useEffect(() => {
    setSessionHooks({
      current: () => {
        const stored = readStoredSession() ?? latest.current;
        return stored ? { accessToken: stored.accessToken, refreshToken: stored.refreshToken ?? null } : null;
      },
      onRenewed: (tokens) => {
        const base = readStoredSession() ?? latest.current;
        if (base) update({ ...base, ...tokens, renewedAt: Date.now() });
      },
      onEnded: (message) => {
        update(null);
        setEndedReason(message);
      },
    });
    return () => setSessionHooks(null);
  }, [update]);

  // Activity in this tab is shared with the others; once a minute, an
  // admin's tokens are renewed if there was some since they were last
  // renewed and they're getting old. (Portal sessions: the server renews them.)
  const signedIn = session !== null;
  useEffect(() => {
    if (!signedIn) return;
    let lastWrite = 0;
    function activity() {
      const now = Date.now();
      if (now - lastWrite < ACTIVITY_WRITE_MS) return;
      lastWrite = now;
      recordActivity(now);
    }
    activity();
    const events = ["mousedown", "keydown", "touchstart", "scroll"] as const;
    for (const e of events) window.addEventListener(e, activity, { passive: true });
    const timer = window.setInterval(() => {
      const current = latest.current;
      if (!current || current.kind === "portal") return;
      const now = Date.now();
      const renewedAt = current.renewedAt ?? 0;
      if (lastActivity() > renewedAt && now - renewedAt >= RENEW_WHILE_ACTIVE_MS) void keepSessionAlive();
    }, CHECK_MS);
    return () => {
      window.clearInterval(timer);
      for (const e of events) window.removeEventListener(e, activity);
    };
  }, [signedIn]);

  const value = useMemo(() => ({ session, endedReason, signIn, signOut }), [session, endedReason, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

/**
 * Convenience for screens that only render behind the login gate: returns the
 * access token, throwing if somehow called without a session.
 */
export function useToken(): string {
  const { session } = useAuth();
  if (!session) throw new Error("useToken called outside an authenticated screen");
  return session.accessToken;
}
