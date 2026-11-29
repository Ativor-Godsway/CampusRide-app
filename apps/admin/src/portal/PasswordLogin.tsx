import { useState } from "react";
import { portalLogin } from "../api";
import { signInError } from "../lib/messages";
import { useAuth } from "../auth";
import { afterSignIn } from "../shell/nav";

/** "investor" on investor.campusride.app, "finance" on finance.campusride.app, else null (the admin site). */
export function portalHost(hostname: string = typeof window === "undefined" ? "" : window.location.hostname): "investor" | "finance" | null {
  if (hostname.startsWith("investor.")) return "investor";
  if (hostname.startsWith("finance.")) return "finance";
  return null;
}

/**
 * Phone + password sign-in for the finance person and the investor. Their
 * accounts and passwords come from an admin (Settings → Portal users):
 * there is no sign-up and no "forgot password" here on purpose.
 */
export function PasswordLogin({ onAdmin }: { onAdmin?: () => void }) {
  const { signIn, endedReason } = useAuth();
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const host = portalHost();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await portalLogin(phone, password);
      setPassword("");
      // Keep a link the person opened (/supply), else their landing page.
      window.history.replaceState(null, "", afterSignIn(r.user.role, window.location.pathname, window.location.search));
      signIn({
        user: { id: r.user.id, name: r.user.name, phone: "", role: r.user.role },
        accessToken: r.token,
        sessionExpiresAt: r.sessionExpiresAt,
        signedInWith: "password",
        kind: "portal",
      });
    } catch (err) {
      setError(signInError(err, "password"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>{host === "investor" ? "CampusRide investor portal" : host === "finance" ? "CampusRide finance" : "Finance and investor sign-in"}</h1>
      <p className="muted">Sign in with your phone number and password.</p>
      <form onSubmit={submit}>
        <label htmlFor="portal-phone">Phone number</label>
        <input id="portal-phone" type="tel" autoComplete="username" placeholder="0XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} required />
        <label htmlFor="portal-password">Password</label>
        <input id="portal-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button type="submit" disabled={busy || !phone.trim() || !password}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
      {!error && endedReason ? <p className="muted">{endedReason}</p> : null}
      <p className="muted small">Forgot your password? Ask the CampusRide admin for a new one.</p>
      {onAdmin ? (
        <button type="button" className="link" onClick={onAdmin}>
          CampusRide admin? Sign in with a phone code
        </button>
      ) : null}
    </>
  );
}
