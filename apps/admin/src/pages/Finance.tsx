import { useState } from "react";
import { addFinanceAccount, getFinanceEntries, getFinanceSummary, type FinanceEntry, type FinanceSummary, friendlyError } from "../api";
import { useToken } from "../auth";
import { Chip } from "../components/Chip";
import { DataTable, type Column } from "../components/DataTable";
import { PeriodPicker } from "../components/PeriodPicker";
import { StatTile, TileRow } from "../components/StatTile";
import { Loaded } from "../components/States";
import { useToast } from "../components/Toast";
import { cedis } from "../lib/money";
import { periodLabel, periodQuery } from "../lib/period";
import { useSiteRole } from "../lib/role";
import { useRouter } from "../lib/router";
import { dayAndTime } from "../lib/time";
import { usePagePeriod } from "../lib/usePeriod";
import { usePolled } from "../lib/usePolled";
import { Freshness, Page, Section } from "../shell/Page";
import { EntryDetail, differenceText } from "../finance/EntryDetail";
import { EntryForm, TYPE_WORDS } from "../finance/EntryForm";

/** Entries for the table: kind, amount, where, the flag. */
const COLUMNS: Column<FinanceEntry>[] = [
  { key: "seq", header: "#", render: (e) => e.seq, sortValue: (e) => e.seq },
  { key: "when", header: "When", render: (e) => dayAndTime(e.occurredAt), sortValue: (e) => e.occurredAt },
  { key: "kind", header: "Kind", render: (e) => TYPE_WORDS[e.type] },
  { key: "category", header: "Category", render: (e) => e.categoryLabel, phoneHidden: true },
  {
    key: "amount",
    header: "Amount",
    align: "right",
    render: (e) => (
      <span className={e.type === "OUT" ? "num fin-out" : "num"}>
        {e.type === "OUT" ? "−" : e.type === "IN" ? "+" : ""}
        {cedis(e.amountPesewas)}
      </span>
    ),
    sortValue: (e) => e.amountPesewas,
  },
  { key: "account", header: "Account", render: (e) => `${e.account.name}${e.toAccount ? ` → ${e.toAccount.name}` : ""}`, phoneHidden: true },
  { key: "who", header: "Paid to / from", render: (e) => (e.type === "OPENING" ? "—" : e.counterparty), phoneHidden: true },
  {
    key: "check",
    header: "Balance check",
    render: (e) => {
      const open = e.checks.filter((c) => c.status === "open");
      if (open.length) return open.map((c) => <Chip key={c.accountId} tone="red">{differenceText(c.diffPesewas)}</Chip>);
      const cleared = e.checks.find((c) => c.status === "cleared");
      if (cleared) return <span className="muted small">{differenceText(cleared.diffPesewas)} · cleared</span>;
      return <Chip tone="green">Matches</Chip>;
    },
  },
  { key: "fix", header: "", render: (e) => (e.correctedBy.length ? <span className="muted small">corrected</span> : e.corrects ? <span className="muted small">fixes #{e.corrects.seq}</span> : null), phoneHidden: true },
];

function CategoryBars({ items }: { items: Array<{ label: string; pesewas: number }> }) {
  const top = Math.max(1, ...items.map((i) => i.pesewas));
  if (!items.length) return <p className="muted">Nothing spent in this period.</p>;
  return (
    <ul className="bar-list fin-bars" aria-label="Money out by category">
      {items.map((i) => (
        <li key={i.label}>
          <span className="bar-label">{i.label}</span>
          <span className="bar-track" aria-hidden="true">
            <span className="bar-fill" style={{ width: `${(Math.max(0, i.pesewas) / top) * 100}%` }} />
          </span>
          <span className="bar-value num">{cedis(i.pesewas)}</span>
        </li>
      ))}
    </ul>
  );
}

function AddAccount({ onAdded }: { onAdded: () => void }) {
  const token = useToken();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [holder, setHolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <button type="button" className="tonal-button" onClick={() => setOpen(true)}>
        Add an account
      </button>
    );
  return (
    <form
      className="fin-form-grid"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await addFinanceAccount(token, { name, holder });
          toast(`${name} added. Its opening balance is the first entry.`);
          setOpen(false);
          setName("");
          setHolder("");
          onAdded();
        } catch (err) {
          setError(friendlyError(err, "We couldn't add the account. Please try again."));
        }
      }}
    >
      <label className="field">
        <span>Account name</span>
        <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required />
      </label>
      <label className="field">
        <span>Who holds it</span>
        <input value={holder} maxLength={120} onChange={(e) => setHolder(e.target.value)} placeholder="e.g. Owner, Ecobank" required />
      </label>
      <div className="row-buttons">
        <button type="submit" className="primary-button">Add</button>
        <button type="button" className="tonal-button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
    </form>
  );
}

function Accounts({ s }: { s: FinanceSummary }) {
  return (
    <div className="fin-accounts">
      {s.accounts.map((a) => (
        <div key={a.id} className={a.openFlags ? "card fin-account fin-account-flagged" : "card fin-account"}>
          <div className="muted small">
            {a.name} · {a.holder}
          </div>
          {a.opened ? (
            <>
              <div className="fin-balance-big num">{cedis(a.balancePesewas)}</div>
              <div className="muted small">The books say {cedis(a.expectedPesewas)}</div>
              {a.differenceText ? <Chip tone="red">{a.differenceText}</Chip> : <Chip tone="green">Matches</Chip>}
              {a.openFlags ? <div className="fin-red small">{a.openFlags === 1 ? "1 balance to check" : `${a.openFlags} balances to check`}</div> : null}
            </>
          ) : (
            <div className="muted">No opening balance yet</div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Finance: the money accounts, what came in and went out (Today / This week
 * / This month / All time / Custom), spend by category, every entry with its
 * receipts and balance screenshots, and every balance that doesn't match the
 * books, flagged in red until a correction clears it.
 *
 * Admins and the finance person submit entries; the investor reads only. The
 * server enforces the same.
 */
export function FinancePage() {
  const token = useToken();
  const role = useSiteRole();
  const canWrite = role === "ADMIN" || role === "FINANCE";
  const { search, setParams } = useRouter();
  const [period, setPeriod] = usePagePeriod("finance", "this-month");
  const range = period.preset === "all-time" ? "" : periodQuery(period);
  const accountFilter = search.get("account") ?? "";
  const flaggedOnly = search.get("flagged") === "1";
  const entryId = search.get("entry");
  const [form, setForm] = useState<{ original: FinanceEntry | null } | null>(null);
  const [version, setVersion] = useState(0);
  const summary = usePolled(() => getFinanceSummary(token, range), `${range}|${version}`, undefined, "Loading the finance summary");
  const entriesQuery = [range, accountFilter ? `accountId=${accountFilter}` : "", flaggedOnly ? "flagged=true" : ""].filter(Boolean).join("&");
  const entries = usePolled(() => getFinanceEntries(token, entriesQuery), `${entriesQuery}|${version}`, undefined, "Loading the entries");
  const refresh = () => setVersion((v) => v + 1);

  return (
    <Page
      title="Finance"
      subtitle={`${periodLabel(period)}${role === "INVESTOR" ? " · read-only" : ""}`}
      controls={
        <>
          <PeriodPicker value={period} onChange={setPeriod} choices={["today", "this-week", "this-month", "all-time"]} />
          <Freshness updatedAt={summary.updatedAt} onRefresh={refresh} loading={summary.loading} />
        </>
      }
    >
      <Loaded {...summary} onRetry={summary.refresh} what="Loading the books…">
        {(s) => (
          <>
            {s.mismatches.open > 0 ? (
              <div className="alert alert-red" role="alert">
                <strong>
                  {s.mismatches.open === 1 ? "1 balance to check" : `${s.mismatches.open} balances to check`}
                </strong>
                <span>
                  {s.mismatches.missingPesewas ? `${cedis(s.mismatches.missingPesewas)} missing` : ""}
                  {s.mismatches.missingPesewas && s.mismatches.extraPesewas ? " · " : ""}
                  {s.mismatches.extraPesewas ? `${cedis(s.mismatches.extraPesewas)} extra` : ""}. A correction entry will clear it:{" "}
                  {s.mismatches.list.map((m, i) => (
                    <span key={`${m.entryId}${m.accountId}`}>
                      {i ? ", " : ""}
                      <button type="button" className="text-button" onClick={() => setParams({ entry: m.entryId })}>
                        #{m.seq} ({m.accountName}: {m.text})
                      </button>
                    </span>
                  ))}
                </span>
              </div>
            ) : null}
            <Accounts s={s} />
            <TileRow>
              <StatTile label="Money in" value={cedis(s.totals.inPesewas)} note={s.totals.inByCategory.map((c) => `${c.label} ${cedis(c.pesewas)}`).join(" · ") || "Nothing in this period"} />
              <StatTile label="Money out" value={cedis(s.totals.outPesewas)} />
              <StatTile label="Transfers" value={cedis(s.totals.transferredPesewas)} note="Between accounts (not in or out)" />
              <StatTile label="Balances to check" value={String(s.mismatches.open)} noteTone={s.mismatches.open ? "warn" : undefined} note={s.mismatches.open ? "Shown in red until a correction clears it" : "Every balance matches"} />
              {s.drivers ? (
                <>
                  <StatTile
                    label="Owed to drivers"
                    value={cedis(s.drivers.owedToDriversPesewas)}
                    noteTone={s.drivers.owedToDriversPesewas ? "warn" : undefined}
                    note={s.drivers.driversOwed ? `${s.drivers.driversOwed} drivers: launch bonus beyond their commission, to pay out (Payouts → Bonus)` : "Nothing to pay out"}
                  />
                  <StatTile label="Launch bonus" value={cedis(s.drivers.bonusPesewas)} note={`Earned in this period · drivers owe ${cedis(s.drivers.owedByDriversPesewas)} commission`} />
                </>
              ) : null}
            </TileRow>
            <div className="grid-2">
              <Section title="Spend by category">
                <CategoryBars items={s.totals.outByCategory} />
              </Section>
              <Section title={canWrite ? "Record money" : "About these numbers"}>
                {canWrite ? (
                  <div className="stack-tight">
                    <p className="muted small">Each entry needs a receipt, the balance left and a screenshot of it. Entries stay as submitted; a correction fixes any mistake.</p>
                    <button type="button" className="primary-button" onClick={() => setForm({ original: null })}>
                      New entry
                    </button>
                    {role === "ADMIN" ? <AddAccount onAdded={refresh} /> : null}
                  </div>
                ) : (
                  <p className="muted small">
                    Balances are as the finance person typed them, each with a screenshot. &ldquo;The books say&rdquo; is the opening balance plus every entry since. Any difference shows in red until a
                    correction explains it.
                  </p>
                )}
              </Section>
            </div>
            <Section
              title="Entries"
              actions={
                <div className="toolbar">
                  <label className="field inline">
                    <span>Account</span>
                    <select value={accountFilter} onChange={(e) => setParams({ account: e.target.value || null }, { replace: true })}>
                      <option value="">All</option>
                      {s.accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field inline">
                    <input type="checkbox" checked={flaggedOnly} onChange={(e) => setParams({ flagged: e.target.checked ? "1" : null }, { replace: true })} />
                    <span>Mismatches only</span>
                  </label>
                </div>
              }
            >
              <DataTable
                columns={COLUMNS}
                rows={entries.data?.entries ?? []}
                rowKey={(e) => e.id}
                loading={entries.loading && !entries.data}
                error={entries.error}
                onRetry={entries.refresh}
                onRowClick={(e) => setParams({ entry: e.id })}
                rowLabel={(e) => `Open entry #${e.seq}`}
                pageSize={50}
                empty="No entries in this period yet."
              />
            </Section>
            {form ? (
              <EntryForm
                summary={s}
                original={form.original}
                onClose={() => setForm(null)}
                onDone={(e) => {
                  setForm(null);
                  refresh();
                  setParams({ entry: e.id });
                }}
              />
            ) : entryId ? (
              <EntryDetail
                id={entryId}
                canWrite={canWrite}
                onClose={() => setParams({ entry: null })}
                onOpen={(id) => setParams({ entry: id })}
                onCorrect={(e) => {
                  setParams({ entry: null });
                  setForm({ original: e });
                }}
              />
            ) : null}
          </>
        )}
      </Loaded>
    </Page>
  );
}
