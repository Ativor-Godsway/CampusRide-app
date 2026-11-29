import { useState } from "react";
import { friendlyError, signOutMeEverywhere } from "../api";
import { useAuth, useToken } from "../auth";

/**
 * Settings → Admin users → Your sessions: an admin stays signed in for 30
 * days after they last use the site, on every browser they signed in on.
 * "Sign out everywhere" ends all of them at once, this one too (say a
 * laptop was lost).
 */
export function MySessionsCard() {
  const token = useToken();
  const { signOut } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const { ended } = await signOutMeEverywhere(token);
      void ended;
      signOut("You're signed out everywhere.");
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <div className="stack-tight">
      <p className="muted small">Lost a device, or used a shared computer? Sign out everywhere, and every browser (this one too) will ask you to sign in again.</p>
      {confirming ? (
        <div className="row-buttons">
          <button type="button" className="danger-button" disabled={busy} onClick={() => void go()}>
            {busy ? "Signing out…" : "Yes, sign me out everywhere"}
          </button>
          <button type="button" className="tonal-button" disabled={busy} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="row-buttons">
          <button type="button" className="tonal-button" onClick={() => setConfirming(true)}>
            Sign out everywhere
          </button>
        </div>
      )}
      {error ? <p className="error-text small">{error}</p> : null}
    </div>
  );
}
