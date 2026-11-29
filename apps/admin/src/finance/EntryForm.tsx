import { Fragment, useState } from "react";
import { ApiError, submitFinanceEntry, type FinanceEntry, type FinanceEntryType, type FinanceFileMeta, type FinanceMethod, type FinanceSummary, friendlyError } from "../api";
import { useToken } from "../auth";
import { DetailDrawer } from "../components/DetailDrawer";
import { cedis, parseCedis } from "../lib/money";
import { uploadChosenFile } from "./upload";
import { fileSize } from "./FileView";

const METHODS: Array<{ value: FinanceMethod; label: string }> = [
  { value: "MOMO", label: "MoMo" },
  { value: "BANK", label: "Bank" },
  { value: "CASH", label: "Cash" },
];

export const TYPE_WORDS: Record<FinanceEntryType, string> = {
  OUT: "Money out",
  IN: "Money in",
  TRANSFER: "Transfer",
  OPENING: "Opening balance",
  CORRECTION: "Correction",
};

/** "2026-11-30T14:05" for a datetime-local field, Ghana time (= UTC). */
export function localNow(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 16);
}

/** The accounts an entry needs a typed balance for (as the server works it out). */
export function accountsFor(type: FinanceEntryType, accountId: string, toAccountId: string, original: FinanceEntry | null): string[] {
  if (type === "CORRECTION" && original) return original.toAccount ? [original.account.id, original.toAccount.id] : [original.account.id];
  if (type === "TRANSFER") return [accountId, toAccountId].filter(Boolean);
  return accountId ? [accountId] : [];
}

function FilePicker({ label, purpose, files, onAdd, onRemove, multiple = false }: { label: string; purpose: "RECEIPT" | "BALANCE_SCREENSHOT"; files: FinanceFileMeta[]; onAdd: (f: FinanceFileMeta) => void; onRemove: (id: string) => void; multiple?: boolean }) {
  const token = useToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function choose(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of Array.from(list)) onAdd(await uploadChosenFile(token, f, purpose));
    } catch (err) {
      // Our own words for a file we couldn't use; the server's only when they're for people.
      setError(err instanceof ApiError || !(err instanceof Error) ? friendlyError(err, "The upload didn't work. Please try again.") : err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="field">
      <span>{label}</span>
      {files.map((f) => (
        <div key={f.id} className="fin-chosen">
          ✓ {f.fileName} <span className="muted small">{fileSize(f.sizeBytes)}</span>
          <button type="button" className="text-button small" onClick={() => onRemove(f.id)}>
            Remove
          </button>
        </div>
      ))}
      {multiple || files.length === 0 ? (
        <input type="file" accept="image/*,application/pdf" multiple={multiple} disabled={busy} onChange={(e) => void choose(e.target.files).then(() => (e.target.value = ""))} />
      ) : null}
      {busy ? <span className="muted small">Uploading…</span> : null}
      {error ? <span className="error-text small">{error}</span> : null}
    </div>
  );
}

/**
 * A new finance entry. Everything is required: account, amount, date and
 * time, category, description, paid to / received from, method, at least one
 * receipt, and for each account it touches the balance left and a
 * screenshot of it. Reviewed once, then submitted for good: entries can't be
 * changed afterwards (a mistake is fixed with a correction).
 */
export function EntryForm({ summary, original, onClose, onDone }: { summary: FinanceSummary; original: FinanceEntry | null; onClose: () => void; onDone: (e: FinanceEntry) => void }) {
  const token = useToken();
  const opened = summary.accounts.filter((a) => a.opened);
  const notOpened = summary.accounts.filter((a) => !a.opened);
  const [type, setType] = useState<FinanceEntryType>(original ? "CORRECTION" : opened.length ? "OUT" : "OPENING");
  const [accountId, setAccountId] = useState(original?.account.id ?? (type === "OPENING" ? (notOpened[0]?.id ?? "") : (opened.find((a) => /float/i.test(a.name))?.id ?? opened[0]?.id ?? "")));
  const [toAccountId, setToAccountId] = useState("");
  const [amount, setAmount] = useState(original ? String((original.amountInForcePesewas ?? original.amountPesewas) / 100) : "");
  const [when, setWhen] = useState(localNow());
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [method, setMethod] = useState<FinanceMethod | "">("");
  const [reason, setReason] = useState("");
  const [receipts, setReceipts] = useState<FinanceFileMeta[]>([]);
  const [balances, setBalances] = useState<Record<string, string>>({});
  const [shots, setShots] = useState<Record<string, FinanceFileMeta | undefined>>({});
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const name = (id: string) => summary.accounts.find((a) => a.id === id)?.name ?? "Account";
  const touched = accountsFor(type, accountId, toAccountId, original);
  const categories = type === "IN" ? summary.categories.in : summary.categories.out;
  const pesewas = parseCedis(amount);
  const needsDetail = type === "IN" || type === "OUT" || type === "TRANSFER";

  function problem(): string | null {
    if (type !== "CORRECTION" && !accountId) return "Please pick an account.";
    if (type === "TRANSFER" && (!toAccountId || toAccountId === accountId)) return "Please pick the account the money went to.";
    if (pesewas === null || pesewas < 0 || (pesewas === 0 && needsDetail)) return "Please enter the amount.";
    if (!when) return "Please add the date and time.";
    if (needsDetail) {
      if (type !== "TRANSFER" && !category) return "Please pick a category.";
      if (!description.trim()) return "Please add a short description.";
      if (!counterparty.trim()) return type === "IN" ? "Please say who the money came from." : "Please say who it was paid to.";
      if (!method) return "Please pick MoMo, bank or cash.";
      if (receipts.length === 0) return "Please add at least one receipt.";
    }
    if (type === "CORRECTION" && !reason.trim()) return "Please say why this needs correcting.";
    for (const a of touched) {
      if (type !== "OPENING" && parseCedis(balances[a] ?? "") === null) return `Please enter the balance left on ${name(a)}.`;
      if (!shots[a]) return `Please add a screenshot of the ${name(a)} balance.`;
    }
    return null;
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const { entry } = await submitFinanceEntry(token, {
        type,
        accountId: original?.account.id ?? accountId,
        toAccountId: type === "TRANSFER" ? toAccountId : null,
        amountPesewas: pesewas ?? 0,
        occurredAt: new Date(`${when}:00.000Z`).toISOString(),
        category: needsDetail && type !== "TRANSFER" ? category : null,
        description: type === "OPENING" ? "Opening balance" : needsDetail ? description.trim() : null,
        counterparty: needsDetail ? counterparty.trim() : null,
        method: needsDetail ? (method as FinanceMethod) : null,
        receiptFileIds: receipts.map((r) => r.id),
        balances: touched.map((a) => ({ accountId: a, balancePesewas: type === "OPENING" ? (pesewas ?? 0) : (parseCedis(balances[a] ?? "") ?? 0), screenshotFileId: shots[a]!.id })),
        correctsId: original?.id ?? null,
        correctionReason: type === "CORRECTION" ? reason.trim() : null,
      });
      onDone(entry);
    } catch (err) {
      setError(friendlyError(err, "The entry didn't save. Please try again."));
      setReview(false);
    } finally {
      setBusy(false);
    }
  }

  const types: FinanceEntryType[] = original ? ["CORRECTION"] : [...(opened.length ? (["OUT", "IN"] as const) : []), ...(opened.length > 1 ? (["TRANSFER"] as const) : []), ...(notOpened.length ? (["OPENING"] as const) : [])];

  return (
    <DetailDrawer title={original ? `Correct entry #${original.seq}` : "New entry"} subtitle="Entries stay as submitted. If something's wrong later, add a correction." onClose={onClose} wide>
      {review ? (
        <div className="stack">
          <h3>Does this look right?</h3>
          <dl className="fin-review">
            <dt>Kind</dt>
            <dd>{TYPE_WORDS[type]}</dd>
            <dt>{type === "CORRECTION" ? "Right amount" : "Amount"}</dt>
            <dd>{cedis(pesewas)}</dd>
            {type === "TRANSFER" ? (
              <>
                <dt>From → to</dt>
                <dd>
                  {name(accountId)} → {name(toAccountId)}
                </dd>
              </>
            ) : (
              <>
                <dt>Account</dt>
                <dd>{name(original?.account.id ?? accountId)}</dd>
              </>
            )}
            {needsDetail ? (
              <>
                <dt>Category</dt>
                <dd>{type === "TRANSFER" ? "Transfer" : categories.find((c) => c.category === category)?.label}</dd>
                <dt>{type === "IN" ? "Received from" : "Paid to"}</dt>
                <dd>{counterparty}</dd>
                <dt>Description</dt>
                <dd>{description}</dd>
                <dt>Method</dt>
                <dd>{METHODS.find((m) => m.value === method)?.label}</dd>
                <dt>Receipts</dt>
                <dd>{receipts.length}</dd>
              </>
            ) : null}
            {type === "CORRECTION" ? (
              <>
                <dt>Reason</dt>
                <dd>{reason}</dd>
              </>
            ) : null}
            {touched.map((a) => (
              <Fragment key={a}>
                <dt>{name(a)} balance</dt>
                <dd>{cedis(type === "OPENING" ? pesewas : parseCedis(balances[a] ?? ""))} · screenshot ✓</dd>
              </Fragment>
            ))}
          </dl>
          <p className="muted small">We&apos;ll check the balance against the books and show any difference in red. Entries stay as submitted; to fix a mistake later, add a correction.</p>
          <div className="row-buttons">
            <button type="button" className="primary-button" disabled={busy} onClick={() => void submit()}>
              {busy ? "Submitting…" : "Submit entry"}
            </button>
            <button type="button" className="tonal-button" disabled={busy} onClick={() => setReview(false)}>
              Back
            </button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            const p = problem();
            setError(p);
            if (!p) setReview(true);
          }}
        >
          {original ? (
            <p className="muted">
              Entry #{original.seq}: {TYPE_WORDS[original.type]} {cedis(original.amountInForcePesewas ?? original.amountPesewas)} · {original.categoryLabel} · {original.account.name}
              {original.toAccount ? ` → ${original.toAccount.name}` : ""}. Both entries stay visible.
            </p>
          ) : (
            <div className="segmented" role="group" aria-label="Kind of entry">
              {types.map((t) => (
                <button
                  key={t}
                  type="button"
                  className={type === t ? "seg active" : "seg"}
                  aria-pressed={type === t}
                  onClick={() => {
                    setType(t);
                    setCategory("");
                    if (t === "OPENING") setAccountId(notOpened[0]?.id ?? "");
                    else if (!opened.some((a) => a.id === accountId)) setAccountId(opened[0]?.id ?? "");
                  }}
                >
                  {TYPE_WORDS[t]}
                </button>
              ))}
            </div>
          )}

          <div className="fin-form-grid">
            {type !== "CORRECTION" ? (
              <label className="field">
                <span>{type === "TRANSFER" ? "From account" : "Account"}</span>
                <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  {(type === "OPENING" ? notOpened : opened).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {type === "TRANSFER" ? (
              <label className="field">
                <span>To account</span>
                <select value={toAccountId} onChange={(e) => setToAccountId(e.target.value)}>
                  <option value="">Choose…</option>
                  {opened
                    .filter((a) => a.id !== accountId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </label>
            ) : null}
            <label className="field">
              <span>{type === "OPENING" ? "Opening balance (GH₵)" : type === "CORRECTION" ? "The right amount (GH₵)" : "Amount (GH₵)"}</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </label>
            <label className="field">
              <span>Date and time (Ghana)</span>
              <input type="datetime-local" value={when} max={localNow(Date.now() + 60_000)} onChange={(e) => setWhen(e.target.value)} />
            </label>
            {type === "IN" || type === "OUT" ? (
              <label className="field">
                <span>Category</span>
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">Choose…</option>
                  {categories.map((c) => (
                    <option key={c.category} value={c.category}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {needsDetail ? (
              <>
                <label className="field">
                  <span>{type === "IN" ? "Received from" : "Paid to"}</span>
                  <input value={counterparty} maxLength={120} onChange={(e) => setCounterparty(e.target.value)} placeholder={type === "OUT" ? "e.g. Driver 4, Facebook ads" : "e.g. Isaac (investor)"} />
                </label>
                <label className="field">
                  <span>Method</span>
                  <select value={method} onChange={(e) => setMethod(e.target.value as FinanceMethod)}>
                    <option value="">Choose…</option>
                    {METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
          </div>
          {needsDetail ? (
            <label className="field">
              <span>Description</span>
              <textarea value={description} maxLength={500} rows={2} onChange={(e) => setDescription(e.target.value)} placeholder="What it was for" />
            </label>
          ) : null}
          {type === "CORRECTION" ? (
            <label className="field">
              <span>Why it needs correcting</span>
              <textarea value={reason} maxLength={500} rows={2} onChange={(e) => setReason(e.target.value)} placeholder="e.g. I typed GH₵100 but the receipt says GH₵150" />
            </label>
          ) : null}
          {needsDetail || type === "CORRECTION" ? (
            <FilePicker
              label={type === "CORRECTION" ? "Supporting files (optional)" : "Receipts (at least one: photo or PDF)"}
              purpose="RECEIPT"
              files={receipts}
              multiple
              onAdd={(f) => setReceipts((r) => [...r, f])}
              onRemove={(id) => setReceipts((r) => r.filter((x) => x.id !== id))}
            />
          ) : null}
          {touched.map((a) => (
            <fieldset key={a} className="fin-balance">
              <legend>{name(a)}: balance after this</legend>
              {type !== "OPENING" ? (
                <label className="field">
                  <span>Balance left, as the account shows it (GH₵)</span>
                  <input inputMode="decimal" value={balances[a] ?? ""} onChange={(e) => setBalances((b) => ({ ...b, [a]: e.target.value }))} placeholder="0.00" />
                </label>
              ) : null}
              <FilePicker
                label="Screenshot of that balance"
                purpose="BALANCE_SCREENSHOT"
                files={shots[a] ? [shots[a]!] : []}
                onAdd={(f) => setShots((s) => ({ ...s, [a]: f }))}
                onRemove={() => setShots((s) => ({ ...s, [a]: undefined }))}
              />
            </fieldset>
          ))}
          {error ? (
            <p className="error-text" role="alert">
              {error}
            </p>
          ) : null}
          <div className="row-buttons">
            <button type="submit" className="primary-button">Review</button>
            <button type="button" className="tonal-button" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </DetailDrawer>
  );
}
