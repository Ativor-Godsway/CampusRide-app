import { useEffect, useState } from "react";
import { bonusDayText, launchBonusProblem, type BonusTier } from "@rida/shared";
import {
  ApiError,
  failureText,
  getBonusReport,
  getBonusTotals,
  recordPayout,
  saveBonusSettings,
  type BonusReport,
  type BonusSettings,
  type BonusTotals,
  type CashMethod,
} from "../api";
import { useToken } from "../auth";
import { ConfirmSubmit } from "../components/ConfirmSubmit";
import { CsvButton } from "../components/CsvButton";
import { DataTable } from "../components/DataTable";
import { StatTile } from "../components/StatTile";
import { Loaded } from "../components/States";
import { useToast } from "../components/Toast";
import { cedis, cedisInput, count, parseCedis } from "../lib/money";
import { dayAndTime, humanDay } from "../lib/time";
import { usePolled } from "../lib/usePolled";
import { Section } from "../shell/Page";

/**
 * Payouts & commission → Bonus: the December launch bonus (server:
 * services/bonus; rules in @rida/shared driver/launchBonus.ts). The settings
 * (on/off, tiers, first and last day, the counting rules), what it cost per
 * day and per week, each driver's riders, tier, bonus, fares, commission and
 * net per day, and what CampusRide owes each driver now, with "Record payout"
 * for money paid to them. Investors see the totals only, no names.
 */
export function BonusTab({ query, readOnly, totalsOnly }: { query: string; readOnly: boolean; totalsOnly: boolean }) {
  const token = useToken();
  if (totalsOnly) return <BonusTotalsView token={token} query={query} />;
  return <BonusAdminView token={token} query={query} readOnly={readOnly} />;
}

function BonusTotalsView({ token, query }: { token: string; query: string }) {
  const totals = usePolled(() => getBonusTotals(token, query), `bonus-totals|${query}`, undefined, "Loading the bonus");
  return (
    <Loaded {...totals} onRetry={totals.refresh} what="Loading the bonus…">
      {(t: BonusTotals) => (
        <>
          <div className="kpi-hero">
            <StatTile dark label="Launch bonus" value={cedis(t.bonusPesewas)} note={t.settings.enabled ? `Ends ${t.settings.endsOn ? bonusDayText(t.settings.endsOn) : "—"}` : "Off"} />
            <StatTile label="Owed to drivers now" value={cedis(t.owedToDriversPesewas)} note={`${count(t.driversOwed)} drivers`} />
          </div>
          <PerWeek rows={t.perWeek} />
          <PerDay rows={t.perDay} />
        </>
      )}
    </Loaded>
  );
}

function BonusAdminView({ token, query, readOnly }: { token: string; query: string; readOnly: boolean }) {
  const report = usePolled(() => getBonusReport(token, query), `bonus|${query}`, undefined, "Loading the bonus");
  return (
    <Loaded {...report} onRetry={report.refresh} what="Loading the bonus…">
      {(r: BonusReport) => (
        <>
          <div className="kpi-hero">
            <StatTile dark label="Launch bonus" value={cedis(r.totals.bonusPesewas)} note="This period, credited against commission" />
            <StatTile label="Commission due" value={cedis(r.totals.commissionPesewas)} note="On fares only, never on the bonus" />
            <StatTile label="Fares" value={cedis(r.totals.faresPesewas)} note="Drivers in the report" />
            <StatTile
              label="CampusRide owes drivers"
              value={cedis(r.totals.owedToDriversPesewas)}
              note={r.totals.driversOwed ? `${count(r.totals.driversOwed)} drivers: pay it out below` : "Nobody: all settled"}
              noteTone={r.totals.driversOwed ? "warn" : undefined}
            />
          </div>
          <BonusSettingsCard settings={r.settings} readOnly={readOnly} onSaved={report.refresh} />
          <PerWeek rows={r.perWeek} />
          <PerDay rows={r.perDay} />
          <PerDriverDay rows={r.perDriverDay} />
          <Balances report={r} readOnly={readOnly} onDone={report.refresh} />
        </>
      )}
    </Loaded>
  );
}

function BonusSettingsCard({ settings, readOnly, onSaved }: { settings: BonusSettings; readOnly: boolean; onSaved: () => void }) {
  const token = useToken();
  const toast = useToast();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [tiers, setTiers] = useState(settings.tiers.map((t) => ({ riders: String(t.riders), amount: cedisInput(t.pesewas) })));
  const [startsOn, setStartsOn] = useState(settings.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(settings.endsOn);
  const [minKm, setMinKm] = useState(String(settings.minTripMeters / 1000));
  const [perRider, setPerRider] = useState(String(settings.maxPerRiderPerDay));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setEnabled(settings.enabled);
    setStartsOn(settings.startsOn ?? "");
    setEndsOn(settings.endsOn);
  }, [settings.enabled, settings.startsOn, settings.endsOn]);

  const parsedTiers: BonusTier[] = tiers.map((t) => ({ riders: Number(t.riders), pesewas: parseCedis(t.amount) ?? NaN }));
  const input = {
    enabled,
    tiers: parsedTiers,
    startsOn: startsOn || null,
    endsOn,
    minTripMeters: Math.round(Number(minKm.replace(",", ".")) * 1000),
    maxPerRiderPerDay: Number(perRider),
  };
  const problem = launchBonusProblem({ ...input, startsOn: input.startsOn ?? (enabled ? endsOn : null) });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      await saveBonusSettings(token, { ...input, startsOn: startsOn ? startsOn : undefined });
      toast("Launch bonus saved");
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? failureText("Saving the launch bonus", err) : "The launch bonus didn't save. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="December launch bonus">
      <fieldset className="read-only" disabled={readOnly}>
        <ConfirmSubmit what="the launch bonus">
          <form className="stack" onSubmit={(e) => void save(e)}>
            <p className="muted small">
              Each Accra day, drivers earn the highest tier they reach (totals, not added up). Riders = paid seats picked up and dropped off; a trip
              under the shortest distance doesn&apos;t count, and the same rider counts at most the times below per driver per day. The bonus is
              credited against the commission they owe; a bigger bonus means CampusRide owes them the difference. Changes apply from today; days
              already over keep what they earned.
            </p>
            <label className="field inline">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>On{!settings.startsOn ? " (the first day becomes today when you save)" : ""}</span>
            </label>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Riders in a day</th>
                  <th>Bonus that day (GH₵, total)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tiers.map((t, i) => (
                  <tr key={i}>
                    <td>
                      <input className="band-input" inputMode="numeric" value={t.riders} onChange={(e) => setTiers((all) => all.map((x, j) => (j === i ? { ...x, riders: e.target.value } : x)))} aria-label={`Tier ${i + 1} riders`} />
                    </td>
                    <td>
                      <input className="band-input" inputMode="decimal" value={t.amount} onChange={(e) => setTiers((all) => all.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} aria-label={`Tier ${i + 1} bonus (GH₵)`} />
                    </td>
                    <td>
                      {tiers.length > 1 ? (
                        <button type="button" className="text-button" onClick={() => setTiers((all) => all.filter((_, j) => j !== i))}>
                          Remove
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="button-row">
              <button type="button" className="tonal-button" disabled={tiers.length >= 8} onClick={() => setTiers((all) => [...all, { riders: "", amount: "" }])}>
                Add a tier
              </button>
            </div>
            <div className="price-grid">
              <label className="field">
                <span>First day</span>
                <input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
              </label>
              <label className="field">
                <span>Last day (inclusive; drivers see &quot;Ends {endsOn ? bonusDayText(endsOn) : "…"}&quot;)</span>
                <input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} required />
              </label>
              <label className="field">
                <span>Shortest trip that counts (km)</span>
                <input inputMode="decimal" value={minKm} onChange={(e) => setMinKm(e.target.value)} />
              </label>
              <label className="field">
                <span>Same rider counts at most (per driver per day)</span>
                <input inputMode="numeric" value={perRider} onChange={(e) => setPerRider(e.target.value)} />
              </label>
            </div>
            {problem ? <p className="error-text">{problem}</p> : null}
            {error ? <p className="error-text" role="alert">{error}</p> : null}
            <div className="row-between">
              <span className="section-meta">{settings.updatedAt ? `Last changed ${dayAndTime(settings.updatedAt)}` : "Not changed yet"}</span>
              <button type="submit" className="primary-button" disabled={busy || !!problem}>
                {busy ? "Saving…" : "Save launch bonus"}
              </button>
            </div>
          </form>
        </ConfirmSubmit>
      </fieldset>
    </Section>
  );
}

function PerWeek({ rows }: { rows: Array<{ weekOf: string; days: number; bonusPesewas: number }> }) {
  return (
    <Section title="Bonus cost per week">
      <DataTable
        columns={[
          { key: "week", header: "Week of", render: (w) => humanDay(w.weekOf), sortValue: (w) => w.weekOf },
          { key: "days", header: "Days", render: (w) => <span className="num">{w.days}</span>, align: "right" },
          { key: "bonus", header: "Bonus", render: (w) => <strong className="num">{cedis(w.bonusPesewas)}</strong>, sortValue: (w) => w.bonusPesewas, align: "right" },
        ]}
        rows={rows}
        rowKey={(w) => w.weekOf}
        empty="No bonus in this period."
        initialSort={{ key: "week", dir: "desc" }}
      />
    </Section>
  );
}

function PerDay({ rows }: { rows: Array<{ day: string; drivers: number; driversPaid: number; riders: number; bonusPesewas: number }> }) {
  return (
    <Section
      title="Bonus cost per day"
      actions={
        <CsvButton
          filename="launch-bonus-per-day.csv"
          header={["Day", "Drivers", "Drivers paid a bonus", "Riders", "Bonus GHS"]}
          rows={() => rows.map((d) => [d.day, d.drivers, d.driversPaid, d.riders, d.bonusPesewas / 100])}
        />
      }
    >
      <DataTable
        columns={[
          { key: "day", header: "Day", render: (d) => humanDay(d.day), sortValue: (d) => d.day },
          { key: "drivers", header: "Drivers", render: (d) => <span className="num">{d.drivers}</span>, align: "right" },
          { key: "paid", header: "Paid a bonus", render: (d) => <span className="num">{d.driversPaid}</span>, align: "right" },
          { key: "riders", header: "Riders", render: (d) => <span className="num">{d.riders}</span>, align: "right" },
          { key: "bonus", header: "Bonus", render: (d) => <strong className="num">{cedis(d.bonusPesewas)}</strong>, sortValue: (d) => d.bonusPesewas, align: "right" },
        ]}
        rows={rows}
        rowKey={(d) => d.day}
        empty="No bonus in this period."
        initialSort={{ key: "day", dir: "desc" }}
        pageSize={31}
      />
    </Section>
  );
}

function PerDriverDay({ rows }: { rows: BonusReport["perDriverDay"] }) {
  return (
    <Section
      title="Per driver per day"
      actions={
        <CsvButton
          filename="launch-bonus-per-driver-day.csv"
          header={["Day", "Driver", "Plate", "Riders", "Riders counted", "Tier (riders)", "Bonus GHS", "Fares GHS", "Commission GHS", "Net GHS (commission - bonus)"]}
          rows={() =>
            rows.map((r) => [r.day, r.driver.name, r.driver.plate ?? "", r.riders, r.countedRiders, r.tierRiders ?? "", r.bonusPesewas / 100, r.faresPesewas / 100, r.commissionPesewas / 100, r.netPesewas / 100])
          }
        />
      }
    >
      <DataTable
        columns={[
          { key: "day", header: "Day", render: (r) => humanDay(r.day), sortValue: (r) => r.day },
          { key: "driver", header: "Driver", render: (r) => <strong>{r.driver.name}</strong>, sortValue: (r) => r.driver.name },
          { key: "riders", header: "Riders", render: (r) => <span className="num">{r.riders === r.countedRiders ? r.riders : `${r.countedRiders} of ${r.riders}`}</span>, sortValue: (r) => r.countedRiders, align: "right" },
          { key: "tier", header: "Tier", render: (r) => (r.tierRiders ? `${r.tierRiders}+` : "—"), sortValue: (r) => r.tierRiders ?? 0, align: "right", phoneHidden: true },
          { key: "bonus", header: "Bonus", render: (r) => <strong className="num">{cedis(r.bonusPesewas)}</strong>, sortValue: (r) => r.bonusPesewas, align: "right" },
          { key: "fares", header: "Fares", render: (r) => <span className="num">{cedis(r.faresPesewas)}</span>, sortValue: (r) => r.faresPesewas, align: "right", phoneHidden: true },
          { key: "comm", header: "Commission", render: (r) => <span className="num">{cedis(r.commissionPesewas)}</span>, sortValue: (r) => r.commissionPesewas, align: "right", phoneHidden: true },
          {
            key: "net",
            header: "Net",
            render: (r) => <span className="num">{r.netPesewas < 0 ? `We owe ${cedis(-r.netPesewas)}` : `Owes ${cedis(r.netPesewas)}`}</span>,
            sortValue: (r) => r.netPesewas,
            align: "right",
          },
        ]}
        rows={rows}
        rowKey={(r) => `${r.day}|${r.driver.userId}`}
        searchText={(r) => `${r.driver.name} ${r.driver.plate ?? ""}`}
        searchLabel="Search drivers"
        empty="No driver earned a bonus in this period."
        initialSort={{ key: "day", dir: "desc" }}
      />
    </Section>
  );
}

function Balances({ report, readOnly, onDone }: { report: BonusReport; readOnly: boolean; onDone: () => void }) {
  const [paying, setPaying] = useState<BonusReport["drivers"][number] | null>(null);
  return (
    <Section title="Balances now (all time)">
      <DataTable
        columns={[
          { key: "driver", header: "Driver", render: (d) => <strong>{d.name}</strong>, sortValue: (d) => d.name },
          { key: "bonus", header: "Bonus earned", render: (d) => <span className="num">{cedis(d.bonusAllTimePesewas)}</span>, sortValue: (d) => d.bonusAllTimePesewas, align: "right" },
          { key: "paidout", header: "Paid out", render: (d) => <span className="num">{cedis(d.paidOutPesewas)}</span>, sortValue: (d) => d.paidOutPesewas, align: "right", phoneHidden: true },
          {
            key: "balance",
            header: "Balance",
            render: (d) =>
              d.balancePesewas < 0 ? (
                <strong className="num">CampusRide owes {cedis(-d.balancePesewas)}</strong>
              ) : d.balancePesewas > 0 ? (
                <span className="num">Driver owes {cedis(d.balancePesewas)}</span>
              ) : (
                <span className="muted">Settled</span>
              ),
            sortValue: (d) => d.balancePesewas,
            align: "right",
          },
          {
            key: "pay",
            header: "",
            render: (d) =>
              d.balancePesewas < 0 && !readOnly ? (
                <button type="button" className="tonal-button" onClick={() => setPaying(d)}>
                  Record payout
                </button>
              ) : null,
          },
        ]}
        rows={report.drivers}
        rowKey={(d) => d.userId}
        empty="No driver earned a bonus in this period."
        initialSort={{ key: "balance", dir: "asc" }}
      />
      {paying ? <RecordPayout driver={paying} onClose={() => setPaying(null)} onDone={onDone} /> : null}
    </Section>
  );
}

function RecordPayout({ driver, onClose, onDone }: { driver: BonusReport["drivers"][number]; onClose: () => void; onDone: () => void }) {
  const token = useToken();
  const toast = useToast();
  const owed = -driver.balancePesewas;
  const [amount, setAmount] = useState(cedisInput(owed));
  const [method, setMethod] = useState<CashMethod>("MOMO");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pesewas = parseCedis(amount);
  const problem = pesewas === null || pesewas <= 0 ? "Enter an amount." : pesewas > owed ? `That's more than CampusRide owes (${cedis(owed)}).` : null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (problem || pesewas === null) return;
    setBusy(true);
    setError(null);
    try {
      await recordPayout(token, { driverId: driver.driverId ?? driver.userId, amountPesewas: pesewas, method, note: note.trim() || null });
      toast(`Payout of ${cedis(pesewas)} to ${driver.name} recorded`);
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? failureText("Recording the payout", err) : "The payout didn't save. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack card" onSubmit={(e) => void save(e)} aria-label={`Record a payout to ${driver.name}`}>
      <strong>
        Pay {driver.name}: CampusRide owes {cedis(owed)}
      </strong>
      <div className="price-grid">
        <label className="field">
          <span>Amount paid (GH₵)</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="field">
          <span>How</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as CashMethod)}>
            <option value="MOMO">MoMo</option>
            <option value="CASH">Cash</option>
            <option value="OTHER">Other</option>
          </select>
        </label>
        <label className="field">
          <span>Note (e.g. MoMo reference)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </label>
      </div>
      {problem ? <p className="error-text">{problem}</p> : null}
      {error ? <p className="error-text" role="alert">{error}</p> : null}
      <div className="button-row">
        <button type="submit" className="primary-button" disabled={busy || !!problem}>
          {busy ? "Saving…" : "Record payout"}
        </button>
        <button type="button" className="text-button" onClick={onClose}>
          Cancel
        </button>
      </div>
      <p className="muted small">Record it in Finance too (money out, category &quot;Driver launch bonus&quot;).</p>
    </form>
  );
}
