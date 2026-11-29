import { describe, expect, it } from "vitest";
import { SCHEDULED_CANCEL_REASON_LABELS, parseScheduledCancelInput, scheduledCancelReasonsFor } from "./riderCancel";

describe("scheduled ride cancel reasons", () => {
  it("the live-ride list plus Class time changed (Changed plans once); driver reasons only once a driver is confirmed", () => {
    const open = scheduledCancelReasonsFor(false);
    expect(open[0]).toBe("CLASS_TIME_CHANGED");
    expect(open).toContain("CHANGED_PLANS");
    expect(open.filter((r) => SCHEDULED_CANCEL_REASON_LABELS[r] === "Changed plans")).toHaveLength(1);
    expect(open).not.toContain("DRIVER_ASKED_TO_CANCEL");
    expect(scheduledCancelReasonsFor(true)).toContain("DRIVER_ASKED_TO_CANCEL");
    expect(open[open.length - 1]).toBe("OTHER");
    expect(SCHEDULED_CANCEL_REASON_LABELS.CLASS_TIME_CHANGED).toBe("Class time changed");
  });

  it("optional (older builds); a known reason; a note only with a reason, trimmed, at most 200", () => {
    expect(parseScheduledCancelInput({})).toEqual({ ok: true, reason: null, note: null });
    expect(parseScheduledCancelInput(undefined)).toEqual({ ok: true, reason: null, note: null });
    expect(parseScheduledCancelInput({ reason: "OTHER", note: "  quiz moved  " })).toEqual({ ok: true, reason: "OTHER", note: "quiz moved" });
    expect(parseScheduledCancelInput({ reason: "PRICE", note: "   " })).toEqual({ ok: true, reason: "PRICE", note: null });
    expect(parseScheduledCancelInput({ reason: "BORED" }).ok).toBe(false);
    expect(parseScheduledCancelInput({ note: "hi" }).ok).toBe(false);
    expect(parseScheduledCancelInput({ reason: "OTHER", note: "x".repeat(201) }).ok).toBe(false);
  });
});
