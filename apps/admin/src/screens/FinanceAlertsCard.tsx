import { useEffect, useState } from "react";
import { getFinanceAlerts, saveFinanceAlerts, friendlyError } from "../api";
import { useToken } from "../auth";
import { useToast } from "../components/Toast";
import { usePolled } from "../lib/usePolled";

/**
 * Settings → Finance alerts: who gets a text message the moment a finance
 * entry is submitted ("MISMATCH" when the balance doesn't match the books).
 * Every admin, every active investor, and any extra numbers.
 */
export function FinanceAlertsCard() {
  const token = useToken();
  const toast = useToast();
  const data = usePolled(() => getFinanceAlerts(token), "finance-alerts", undefined, "Loading finance alerts");
  const [admins, setAdmins] = useState(true);
  const [investors, setInvestors] = useState(true);
  const [extra, setExtra] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loaded = data.data;
  useEffect(() => {
    if (!loaded) return;
    setAdmins(loaded.settings.admins);
    setInvestors(loaded.settings.investors);
    setExtra(loaded.settings.extraPhones.join("\n"));
  }, [loaded]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveFinanceAlerts(token, { admins, investors, extraPhones: extra.split(/[\n,]+/).map((p) => p.trim()).filter(Boolean) });
      toast("Saved");
      data.refresh();
    } catch (err) {
      setError(friendlyError(err, "That didn't save. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save}>
      <label className="field inline">
        <input type="checkbox" checked={admins} onChange={(e) => setAdmins(e.target.checked)} />
        <span>Every admin</span>
      </label>
      <label className="field inline">
        <input type="checkbox" checked={investors} onChange={(e) => setInvestors(e.target.checked)} />
        <span>Every active investor</span>
      </label>
      <label className="field">
        <span>More numbers (one per line)</span>
        <textarea rows={3} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="024 000 0000" />
      </label>
      <div className="row-buttons">
        <button type="submit" className="primary-button" disabled={busy}>
          Save
        </button>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      <div>
        <h3>Who gets the text now</h3>
        {loaded?.recipients.length ? (
          <ul>
            {loaded.recipients.map((r) => (
              <li key={r.phone}>
                {r.label} · {r.phone}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nobody: no text will be sent.</p>
        )}
        <p className="muted small">Example: &ldquo;CampusRide: GHS 200 out - Driver top-ups. Operations float balance GHS 4,800. Details: …&rdquo;</p>
      </div>
    </form>
  );
}
