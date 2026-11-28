import { describe, expect, it } from "vitest";
import {
  amountInForce,
  cedisText,
  checkKey,
  differenceWords,
  effectsOf,
  flagStatuses,
  ledgerBalances,
  rangeTotals,
  type LedgerCheck,
  type LedgerEntry,
} from "./ledger";

let seq = 0;
function entry(over: Partial<LedgerEntry> & Pick<LedgerEntry, "type" | "accountId" | "amountPesewas">): LedgerEntry {
  seq += 1;
  return {
    id: over.id ?? `e${seq}`,
    seq,
    toAccountId: null,
    category: over.type === "OUT" ? "DRIVER_TOP_UPS" : over.type === "IN" ? "INVESTMENT" : over.type === "TRANSFER" ? "TRANSFER" : "OPENING",
    occurredAt: new Date("2026-11-30T10:00:00Z"),
    correctsId: null,
    correctionDeltaPesewas: null,
    ...over,
  };
}
const check = (entryId: string, accountId: string, typed: number, expected: number): LedgerCheck => ({ entryId, accountId, typedPesewas: typed, expectedPesewas: expected, diffPesewas: typed - expected });

describe("finance ledger", () => {
  it("moves money by entry type, transfers on both accounts", () => {
    const open = entry({ type: "OPENING", accountId: "main", amountPesewas: 1_000_000 });
    const out = entry({ type: "OUT", accountId: "main", amountPesewas: 20_000 });
    const tr = entry({ type: "TRANSFER", accountId: "main", toAccountId: "float", amountPesewas: 500_000 });
    const byId = new Map([open, out, tr].map((e) => [e.id, e]));
    expect(effectsOf(tr, byId)).toEqual([
      { accountId: "main", pesewas: -500_000 },
      { accountId: "float", pesewas: 500_000 },
    ]);
    const balances = ledgerBalances([open, out, tr]);
    expect(balances.get("main")).toBe(480_000);
    expect(balances.get("float")).toBe(500_000);
  });

  it("a correction applies its change the way the original moved money", () => {
    const open = entry({ type: "OPENING", accountId: "f", amountPesewas: 500_000 });
    const out = entry({ type: "OUT", accountId: "f", amountPesewas: 20_000 });
    const fix = entry({ type: "CORRECTION", accountId: "f", amountPesewas: 25_000, correctsId: out.id, correctionDeltaPesewas: 5_000 });
    expect(ledgerBalances([open, out, fix]).get("f")).toBe(475_000);
    expect(amountInForce(out.id, [open, out, fix])).toBe(25_000);
    // A transfer's correction touches both accounts, even a zero one.
    const tr = entry({ type: "TRANSFER", accountId: "a", toAccountId: "b", amountPesewas: 100 });
    const zero = entry({ type: "CORRECTION", accountId: "a", amountPesewas: 100, correctsId: tr.id, correctionDeltaPesewas: 0 });
    expect(effectsOf(zero, new Map([[tr.id, tr]])).map((e) => e.accountId)).toEqual(["a", "b"]);
  });

  it("a mismatch stays open until a later exact correction on that account", () => {
    const open = entry({ type: "OPENING", accountId: "f", amountPesewas: 500_000 });
    const out = entry({ type: "OUT", accountId: "f", amountPesewas: 20_000 });
    const next = entry({ type: "OUT", accountId: "f", amountPesewas: 10_000 });
    const exactLater = entry({ type: "IN", accountId: "f", amountPesewas: 0 + 1 });
    const checks = [
      check(open.id, "f", 500_000, 500_000),
      check(out.id, "f", 470_000, 480_000), // GH₵100 missing
      check(next.id, "f", 460_000, 470_000), // still missing
      check(exactLater.id, "f", 470_001, 470_001), // an ordinary exact entry does NOT clear
    ];
    let s = flagStatuses([open, out, next, exactLater], checks);
    expect(s.get(checkKey(out.id, "f"))!.status).toBe("open");
    expect(s.get(checkKey(next.id, "f"))!.status).toBe("open");
    expect(s.get(checkKey(open.id, "f"))!.status).toBe("ok");

    const fix = entry({ type: "CORRECTION", accountId: "f", amountPesewas: 30_000, correctsId: out.id, correctionDeltaPesewas: 10_000 });
    s = flagStatuses([open, out, next, exactLater, fix], [...checks, check(fix.id, "f", 460_001, 460_001)]);
    expect(s.get(checkKey(out.id, "f"))).toMatchObject({ status: "cleared", clearedByEntryId: fix.id });
    expect(s.get(checkKey(next.id, "f"))!.status).toBe("cleared");
  });

  it("a correction that is itself off clears nothing, and other accounts are untouched", () => {
    const a = entry({ type: "OUT", accountId: "a", amountPesewas: 100 });
    const b = entry({ type: "OUT", accountId: "b", amountPesewas: 100 });
    const fix = entry({ type: "CORRECTION", accountId: "a", amountPesewas: 100, correctsId: a.id, correctionDeltaPesewas: 0 });
    const s = flagStatuses([a, b, fix], [check(a.id, "a", 0, 50), check(b.id, "b", 0, 50), check(fix.id, "a", 10, 50)]);
    expect(s.get(checkKey(a.id, "a"))!.status).toBe("open");
    expect(s.get(checkKey(fix.id, "a"))!.status).toBe("open");
    expect(s.get(checkKey(b.id, "b"))!.status).toBe("open");
  });

  it("totals: in, out by category, transfers; openings aren't money in; corrections on their own date", () => {
    const open = entry({ type: "OPENING", accountId: "m", amountPesewas: 900_000 });
    const inv = entry({ type: "IN", accountId: "m", amountPesewas: 100_000 });
    const top = entry({ type: "OUT", accountId: "f", amountPesewas: 20_000 });
    const mkt = entry({ type: "OUT", accountId: "f", amountPesewas: 5_000, category: "MARKETING", occurredAt: new Date("2026-11-01T10:00:00Z") });
    const tr = entry({ type: "TRANSFER", accountId: "m", toAccountId: "f", amountPesewas: 50_000 });
    const fix = entry({ type: "CORRECTION", accountId: "f", amountPesewas: 25_000, correctsId: top.id, correctionDeltaPesewas: 5_000 });
    const all = rangeTotals([open, inv, top, mkt, tr, fix], null, null);
    expect(all).toMatchObject({ inPesewas: 100_000, outPesewas: 30_000, transferredPesewas: 50_000 });
    expect(all.outByCategory).toEqual([
      { category: "DRIVER_TOP_UPS", label: "Driver top-ups", pesewas: 25_000 },
      { category: "MARKETING", label: "Marketing", pesewas: 5_000 },
    ]);
    const nov30 = rangeTotals([open, inv, top, mkt, tr, fix], new Date("2026-11-30T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));
    expect(nov30.outPesewas).toBe(25_000);
  });

  it("words for money and differences", () => {
    expect(differenceWords(-10_000)).toBe("GH₵100 missing");
    expect(differenceWords(250)).toBe("GH₵2.50 extra");
    expect(differenceWords(0)).toBeNull();
    expect(cedisText(480_000, true)).toBe("GHS 4,800");
  });
});
