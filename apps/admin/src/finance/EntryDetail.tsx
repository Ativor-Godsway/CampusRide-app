import { getFinanceEntry, type FinanceCheck, type FinanceEntry } from "../api";
import { useToken } from "../auth";
import { Chip } from "../components/Chip";
import { DetailDrawer } from "../components/DetailDrawer";
import { Loaded } from "../components/States";
import { cedis } from "../lib/money";
import { dayAndTime } from "../lib/time";
import { usePolled } from "../lib/usePolled";
import { FileView } from "./FileView";
import { TYPE_WORDS } from "./EntryForm";

const METHOD_WORDS: Record<string, string> = { MOMO: "MoMo", BANK: "Bank", CASH: "Cash" };

/** "GH₵100 missing" / "GH₵2.50 extra", or null when the balance matched. */
export function differenceText(diffPesewas: number): string | null {
  if (diffPesewas === 0) return null;
  return `${cedis(Math.abs(diffPesewas))} ${diffPesewas < 0 ? "missing" : "extra"}`;
}

/** The balance check of one account: typed, expected, and the flag (open in red, or cleared by a correction). */
export function CheckLine({ check }: { check: FinanceCheck }) {
  const diff = differenceText(check.diffPesewas);
  return (
    <div className={check.status === "open" ? "fin-check fin-check-open" : "fin-check"}>
      <div>
        <strong>{check.accountName}</strong>: balance typed {cedis(check.typedPesewas)} · the books say {cedis(check.expectedPesewas)}
      </div>
      {diff ? (
        check.status === "open" ? (
          <Chip tone="red">{diff}</Chip>
        ) : (
          <span className="muted small">
            {diff} · cleared by correction #{check.clearedBySeq}
          </span>
        )
      ) : (
        <Chip tone="green">Matches</Chip>
      )}
    </div>
  );
}

/** One entry in full: what, when, who, its balance checks with screenshots, receipts, and any correction. */
export function EntryDetail({ id, canWrite, onClose, onCorrect, onOpen }: { id: string; canWrite: boolean; onClose: () => void; onCorrect: (e: FinanceEntry) => void; onOpen: (id: string) => void }) {
  const token = useToken();
  const data = usePolled(() => getFinanceEntry(token, id).then((r) => r.entry), `entry:${id}`, undefined, "Loading the entry");
  return (
    <DetailDrawer title={`Entry #${data.data?.seq ?? ""}`} subtitle="Entries stay as submitted. A correction fixes any mistake." onClose={onClose} wide>
      <Loaded {...data} onRetry={data.refresh}>
        {(e) => (
          <div className="stack">
            {e.flagged ? (
              <div className="alert alert-red" role="alert">
                <strong>This balance needs a look</strong>
                <span>The balance typed is different from the books. A correction entry will clear this.</span>
              </div>
            ) : null}
            <dl className="fin-review">
              <dt>Kind</dt>
              <dd>{TYPE_WORDS[e.type]}</dd>
              <dt>Amount</dt>
              <dd>
                {cedis(e.amountPesewas)}
                {e.type === "CORRECTION" && e.correctionDeltaPesewas !== null ? ` (change ${e.correctionDeltaPesewas >= 0 ? "+" : "−"}${cedis(Math.abs(e.correctionDeltaPesewas))})` : ""}
                {e.amountInForcePesewas !== null && e.amountInForcePesewas !== e.amountPesewas ? ` · now ${cedis(e.amountInForcePesewas)} after correction` : ""}
              </dd>
              <dt>Account</dt>
              <dd>
                {e.account.name}
                {e.toAccount ? ` → ${e.toAccount.name}` : ""}
              </dd>
              <dt>Category</dt>
              <dd>{e.categoryLabel}</dd>
              <dt>When</dt>
              <dd>{dayAndTime(e.occurredAt)}</dd>
              {e.type !== "OPENING" ? (
                <>
                  <dt>{e.type === "IN" ? "Received from" : "Paid to"}</dt>
                  <dd>{e.counterparty}</dd>
                  <dt>Method</dt>
                  <dd>{METHOD_WORDS[e.method] ?? e.method}</dd>
                </>
              ) : null}
              <dt>{e.type === "CORRECTION" ? "Reason" : "Description"}</dt>
              <dd>{e.correctionReason ?? e.description}</dd>
              <dt>Submitted</dt>
              <dd>
                {dayAndTime(e.createdAt)} by {e.createdBy.name}
              </dd>
            </dl>
            {e.corrects ? (
              <p>
                Corrects{" "}
                <button type="button" className="text-button" onClick={() => onOpen(e.corrects!.id)}>
                  entry #{e.corrects.seq}
                </button>
              </p>
            ) : null}
            {e.correctedBy.length ? (
              <p>
                Corrected by{" "}
                {e.correctedBy.map((c, i) => (
                  <span key={c.id}>
                    {i ? ", " : ""}
                    <button type="button" className="text-button" onClick={() => onOpen(c.id)}>
                      #{c.seq}
                    </button>
                  </span>
                ))}
              </p>
            ) : null}
            <h3>Balance check</h3>
            {e.checks.map((c) => (
              <div key={c.accountId} className="stack-tight">
                <CheckLine check={c} />
                <FileView file={c.screenshot} />
              </div>
            ))}
            {e.receipts.length ? (
              <>
                <h3>Receipts</h3>
                <div className="fin-files">
                  {e.receipts.map((f) => (
                    <FileView key={f.id} file={f} />
                  ))}
                </div>
              </>
            ) : null}
            {canWrite && e.type !== "CORRECTION" ? (
              <button type="button" className="tonal-button" onClick={() => onCorrect(e)}>
                Correct this entry
              </button>
            ) : null}
          </div>
        )}
      </Loaded>
    </DetailDrawer>
  );
}
