import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_DISTANCE_PRICING,
  distanceBandLabel,
  distancePricingProblem,
  distanceSharedBySeats,
  distanceText,
  type DistancePricing,
} from "@rida/shared";
import { ApiError, failureText, getFarPricing, getPlaces, previewDistance, saveDistancePricing, type AdminPlace, type FarPricing } from "../api";
import { useToken } from "../auth";
import { cedis, cedisInput, parseCedis } from "../lib/money";
import { dayAndTime } from "../lib/time";

interface Row {
  /** The band's upper cut-off in km ("" for the last band). */
  upToKm: string;
  price: string;
}

const km = (meters: number) => String(Math.round(meters / 100) / 10);
const parseKm = (input: string): number | null => {
  const t = input.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 1000);
};

function rowsOf(p: DistancePricing): Row[] {
  return p.bandPesewas.map((price, i) => ({ upToKm: i < p.cutoffsMeters.length ? km(p.cutoffsMeters[i]!) : "", price: cedisInput(price) }));
}

/**
 * Shared by road distance (server: services/ride/farePricing.ts, rules in
 * @rida/shared pricing/distanceBands.ts, 2026-12-03). A Shared seat costs the
 * price of the band its trip's road distance falls in (pickup pin to drop-off
 * pin, on the campus road graph); 2 seats = 2 × band − the 2-seat discount, 3
 * seats = 3 × band − the 3-seat discount. On, it replaces the seat prices and
 * the far-trip rule below; Ride alone is unchanged. New bookings only; the
 * preview measures a real trip between two places. Audit-logged.
 */
export function DistancePricingCard() {
  const token = useToken();
  const [loaded, setLoaded] = useState<FarPricing | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [d2, setD2] = useState("");
  const [d3, setD3] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [places, setPlaces] = useState<AdminPlace[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [preview, setPreview] = useState<{ from: string; to: string; meters: number | null } | null>(null);

  const show = (f: FarPricing) => {
    setLoaded(f);
    const p = f.distance ?? { ...DEFAULT_DISTANCE_PRICING, enabled: false };
    setEnabled(p.enabled);
    setRows(rowsOf(p));
    setD2(cedisInput(p.seat2DiscountPesewas));
    setD3(cedisInput(p.seat3DiscountPesewas));
  };
  useEffect(() => {
    getFarPricing(token).then(show, (err) => setError(failureText("Loading the distance prices", err)));
    getPlaces(token).then(
      (r) => {
        const active = r.places.filter((p) => p.isActive).sort((a, b) => a.name.localeCompare(b.name));
        setPlaces(active);
        // Diaspora → JQB by default (the example the owner asked for).
        setFrom(active.find((p) => /jean nelson|diaspora|hilla limann/i.test(p.name))?.id ?? active[0]?.id ?? "");
        setTo(active.find((p) => /james quartey|jqb/i.test(p.name))?.id ?? active[1]?.id ?? "");
      },
      () => undefined,
    );
  }, [token]);

  useEffect(() => {
    if (!from || !to || from === to) {
      setPreview(null);
      return;
    }
    let live = true;
    previewDistance(token, from, to).then(
      (r) => live && setPreview(r),
      () => live && setPreview(null),
    );
    return () => {
      live = false;
    };
  }, [token, from, to]);

  const values: DistancePricing = useMemo(
    () => ({
      enabled,
      cutoffsMeters: rows.slice(0, -1).map((r) => parseKm(r.upToKm) ?? NaN),
      bandPesewas: rows.map((r) => parseCedis(r.price) ?? NaN),
      seat2DiscountPesewas: parseCedis(d2) ?? NaN,
      seat3DiscountPesewas: parseCedis(d3) ?? NaN,
    }),
    [enabled, rows, d2, d3],
  );
  const problem = distancePricingProblem(values);
  const saved = loaded?.distance;
  const unchanged = saved !== undefined && JSON.stringify(saved) === JSON.stringify(values);

  const setRow = (i: number, change: Partial<Row>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const addBand = () =>
    setRows((all) => {
      const last = all[all.length - 1]!;
      const prevCut = parseKm(all[all.length - 2]?.upToKm ?? "0") ?? 0;
      return [...all.slice(0, -1), { ...last, upToKm: km(prevCut + 600) }, { upToKm: "", price: last.price }];
    });
  const removeBand = (i: number) =>
    setRows((all) => {
      if (all.length <= 1) return all;
      const next = all.filter((_, j) => j !== i);
      next[next.length - 1] = { ...next[next.length - 1]!, upToKm: "" };
      return next;
    });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      show(await saveDistancePricing(token, values));
      setNotice(
        values.enabled
          ? "Saved. New bookings are priced by distance at once; rides and scheduled seats already booked keep their price."
          : "Saved. Distance pricing is off: new bookings use the seat prices and far trips below.",
      );
    } catch (err) {
      setError(err instanceof ApiError ? failureText("Saving the distance prices", err) : "The distance prices didn't save. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const previewLine = (() => {
    if (!preview) return null;
    if (preview.meters === null) return `${preview.from} → ${preview.to}: no route found`;
    if (problem) return `${preview.from} → ${preview.to}: ${distanceText(preview.meters)}`;
    const [one, two, three] = distanceSharedBySeats(preview.meters, values);
    return `${preview.from} → ${preview.to}: ${distanceText(preview.meters)} · ${cedis(one)} (2 seats ${cedis(two)}, 3 seats ${cedis(three)})`;
  })();

  if (!loaded) return error ? <p className="error-text" role="alert">{error}</p> : <p className="muted">Loading…</p>;
  if (!loaded.distance) return <p className="muted">This server doesn&apos;t price by distance yet. Deploy the server first.</p>;

  return (
    <form className="stack" onSubmit={(e) => void save(e)}>
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      {notice ? <p className="saved-note">✓ {notice}</p> : null}
      <label className="field inline">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        <span>
          <strong>Price Shared by road distance</strong>
          <br />
          <span className="muted small">
            On: a Shared seat costs its distance band (replaces the seat prices and far trips below). Ride alone stays one price.
          </span>
        </span>
      </label>
      <table className="data-table">
        <thead>
          <tr>
            <th>Road distance</th>
            <th>Up to (km)</th>
            <th>1 seat (GH₵)</th>
            <th className="num">2 seats</th>
            <th className="num">3 seats</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const at = i === 0 ? 0 : (values.cutoffsMeters[i - 1] ?? 0) + 1;
            const seats = problem ? null : distanceSharedBySeats(at, values);
            return (
              <tr key={i}>
                <td>{Number.isFinite(values.cutoffsMeters[0] ?? 0) ? distanceBandLabel(i, values.cutoffsMeters.map((c) => (Number.isFinite(c) ? c : 0))) : "—"}</td>
                <td>
                  {i < rows.length - 1 ? (
                    <input className="band-input" inputMode="decimal" value={r.upToKm} onChange={(e) => setRow(i, { upToKm: e.target.value })} aria-label={`Band ${i + 1} up to (km)`} />
                  ) : (
                    <span className="muted">and over</span>
                  )}
                </td>
                <td>
                  <input className="band-input" inputMode="decimal" value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} aria-label={`Band ${i + 1} price (GH₵)`} />
                </td>
                <td className="num">{seats ? cedis(seats[1]) : "—"}</td>
                <td className="num">{seats ? cedis(seats[2]) : "—"}</td>
                <td>
                  {rows.length > 1 ? (
                    <button type="button" className="text-button" onClick={() => removeBand(i)} aria-label={`Remove band ${i + 1}`}>
                      Remove
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="row-between">
        <button type="button" className="tonal-button" onClick={addBand} disabled={rows.length >= 8}>
          Add a band
        </button>
        <span className="muted small">A cut-off belongs to the band below it: exactly 1.4 km is the first band.</span>
      </div>
      <div className="price-grid">
        <label className="price-item">
          <strong>2-seat discount</strong>
          <span className="price-input">
            GH₵
            <input inputMode="decimal" value={d2} onChange={(e) => setD2(e.target.value)} aria-label="2-seat discount (GH₵)" />
          </span>
          <p>2 seats = 2 × the band price − this.</p>
        </label>
        <label className="price-item">
          <strong>3-seat discount</strong>
          <span className="price-input">
            GH₵
            <input inputMode="decimal" value={d3} onChange={(e) => setD3(e.target.value)} aria-label="3-seat discount (GH₵)" />
          </span>
          <p>3 seats = 3 × the band price − this.</p>
        </label>
      </div>
      <div className="stack-tight">
        <strong>Preview a trip</strong>
        <div className="button-row">
          <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From">
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span aria-hidden="true">→</span>
          <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="To">
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <span className="example" aria-live="polite">
          {previewLine ?? "Choose two different places."}
        </span>
      </div>
      {problem ? <p className="error-text">{problem}</p> : null}
      <div className="row-between">
        <span className="section-meta">
          {loaded.settings.updatedAt ? `Prices last changed by ${loaded.settings.updatedBy?.name ?? "an admin"} · ${dayAndTime(loaded.settings.updatedAt)}.` : "Not changed yet."} New
          bookings use a change at once; rides and scheduled seats already booked keep their price.
        </span>
        <button type="submit" className="primary-button" disabled={busy || !!problem || unchanged}>
          {busy ? "Saving…" : "Save distance prices"}
        </button>
      </div>
    </form>
  );
}
