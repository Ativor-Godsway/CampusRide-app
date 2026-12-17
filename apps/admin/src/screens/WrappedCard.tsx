import { useEffect, useState } from "react";
import { WRAPPED_TITLE_MAX, wrappedSettingsProblem, type WrappedSettingsView } from "@rida/shared";
import { ApiError, failureText, getWrappedSettings, saveWrappedSettings } from "../api";
import { useToken } from "../auth";
import { dayAndTime } from "../lib/time";

/** "2026-12-13" + "17:20" (Ghana = GMT) as an ISO time; "" + "" = no end (up to now). */
export function wrappedEndIso(date: string, time: string): string | null {
  if (!date) return null;
  return `${date}T${time || "23:59"}:00.000Z`;
}

/**
 * CampusRide Wrapped (server: services/wrapped): the riders' "Founding
 * Riders, Semester 1" story in the rider app. On or off, until when it
 * counts (from the launch, 22 Nov 17:20 GMT), and the title after
 * "CampusRide Wrapped · ". Riders' stories are cached for an hour; a change
 * here clears them. Audit-logged.
 */
export function WrappedCard() {
  const token = useToken();
  const [loaded, setLoaded] = useState<WrappedSettingsView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const show = (s: WrappedSettingsView) => {
    setLoaded(s);
    setEnabled(s.enabled);
    setTitle(s.title);
    setDate(s.periodEnd ? s.periodEnd.slice(0, 10) : "");
    setTime(s.periodEnd ? s.periodEnd.slice(11, 16) : "");
  };
  useEffect(() => {
    getWrappedSettings(token).then((d) => show(d.settings), (err) => setError(failureText("Loading the Wrapped settings", err)));
  }, [token]);

  const periodEnd = wrappedEndIso(date, time);
  const problem = wrappedSettingsProblem({ title, periodEnd });
  const unchanged = loaded !== null && enabled === loaded.enabled && title.trim() === loaded.title && periodEnd === loaded.periodEnd;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      show((await saveWrappedSettings(token, { enabled, periodEnd, title: title.trim() })).settings);
      setNotice(enabled ? "Saved. Riders see Wrapped the next time Home opens." : "Saved. Wrapped is hidden in the rider app, and shared links stop working.");
    } catch (err) {
      setError(err instanceof ApiError ? failureText("Saving the Wrapped settings", err) : "Saving failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="inset">
      <h3>CampusRide Wrapped</h3>
      <p className="muted">
        Each rider&apos;s ride story in the rider app: their rides, top places, rider type, and a picture to share. Counted from the launch (22 November,
        17:20 GMT). Off: the app shows nothing and shared links stop working.
      </p>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {notice ? <p className="muted">{notice}</p> : null}
      {!loaded ? (
        <p className="muted">Loading…</p>
      ) : (
        <form className="settings-form" onSubmit={(e) => void save(e)}>
          <label className="settings-option">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Show Wrapped in the rider app
          </label>
          <div className="filters">
            <label className="field">
              <span>Title (after &ldquo;CampusRide Wrapped · &rdquo;)</span>
              <input value={title} maxLength={WRAPPED_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label className="field">
              <span>Period ends (date)</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
              <span className="muted small">Empty: counts up to now</span>
            </label>
            <label className="field">
              <span>Time (Ghana, GMT)</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={!date} />
            </label>
          </div>
          {problem ? <p className="error-text">{problem}</p> : null}
          <p className="muted small">
            {loaded.updatedAt
              ? `Last changed ${dayAndTime(loaded.updatedAt)}${loaded.updatedBy ? ` by ${loaded.updatedBy.name}` : ""}.`
              : "Not changed yet: Wrapped is off."}
          </p>
          <p>
            <button type="submit" className="tonal-button" disabled={busy || !!problem || unchanged}>
              {busy ? "Saving…" : "Save"}
            </button>
          </p>
        </form>
      )}
    </div>
  );
}
