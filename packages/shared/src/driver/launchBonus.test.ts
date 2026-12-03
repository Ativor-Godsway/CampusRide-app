import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAUNCH_BONUS,
  bonusDay,
  bonusDayText,
  bonusEndsText,
  bonusForRiders,
  bonusProgressFraction,
  bonusProgressText,
  bonusTiersProblem,
  bonusUnlockedText,
  countBonusRiders,
  isBonusDay,
  launchBonusProblem,
  nextBonusTier,
  type BonusTrip,
} from "./launchBonus";

const T = DEFAULT_LAUNCH_BONUS.tiers;
const rules = { ...DEFAULT_LAUNCH_BONUS, enabled: true, startsOn: "2026-12-03" };

describe("bonus tiers (totals, not added)", () => {
  it.each([
    [0, 0],
    [9, 0],
    [10, 10_000],
    [14, 10_000],
    [15, 15_000],
    [19, 15_000],
    [20, 20_000],
    [29, 20_000],
    [30, 25_000],
    [31, 25_000],
    [80, 25_000],
  ])("%i riders → %i pesewas", (riders, pesewas) => {
    expect(bonusForRiders(riders, T)).toBe(pesewas);
  });

  it("says how far the next tier is", () => {
    expect(bonusProgressText(13, T)).toBe("13/15 riders: 2 more for GH₵150");
    expect(bonusProgressText(0, T)).toBe("0/10 riders: 10 more for GH₵100");
    expect(bonusProgressText(30, T)).toBe("30 riders: top bonus reached");
    expect(nextBonusTier(9, T)).toEqual({ riders: 10, pesewas: 10_000 });
    expect(bonusProgressFraction(12, T)).toBeCloseTo(0.4);
    expect(bonusProgressFraction(35, T)).toBe(1);
    expect(bonusUnlockedText(5_000)).toBe("+GH₵50 bonus unlocked");
  });

  it("works on unsorted tiers", () => {
    expect(bonusForRiders(16, [...T].reverse())).toBe(15_000);
  });
});

describe("counting riders", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 8, min));
  const trip = (riderId: string, meters: number | null, min: number, seats = 1): BonusTrip => ({ riderId, meters, at: at(min), seats });

  it("counts every paid seat; a booking under 0.7 km by road doesn't count", () => {
    const r = countBonusRiders([trip("a", 699, 1), trip("b", 700, 2), trip("c", 2500, 3, 2), trip("d", null, 4)], rules);
    expect(r).toEqual({ riders: 5, counted: 3, tooShort: 2, repeatRider: 0 });
  });

  it("counts the same rider at most twice per day: the first two drop-offs", () => {
    const r = countBonusRiders([trip("a", 1500, 30), trip("a", 1500, 10), trip("a", 1500, 20, 2), trip("b", 1500, 40)], rules);
    // a@10 (1) + a@20 (2 seats) count; a@30 is the third: not counted.
    expect(r).toEqual({ riders: 5, counted: 4, tooShort: 0, repeatRider: 1 });
  });

  it("a too-short ride doesn't use up one of the rider's two", () => {
    const r = countBonusRiders([trip("a", 300, 1), trip("a", 1500, 2), trip("a", 1500, 3)], rules);
    expect(r.counted).toBe(2);
  });
});

describe("days", () => {
  it("resets at midnight Accra (UTC)", () => {
    expect(bonusDay(new Date("2026-12-03T23:59:59.999Z"))).toBe("2026-12-03");
    expect(bonusDay(new Date("2026-12-04T00:00:00.000Z"))).toBe("2026-12-04");
  });

  it("counts from the first day to the last day inclusive, only while on", () => {
    expect(isBonusDay("2026-12-02", rules)).toBe(false);
    expect(isBonusDay("2026-12-03", rules)).toBe(true);
    expect(isBonusDay("2026-12-09", rules)).toBe(true);
    expect(isBonusDay("2026-12-10", rules)).toBe(false);
    expect(isBonusDay("2026-12-10", { ...rules, endsOn: "2026-12-12" })).toBe(true);
    expect(isBonusDay("2026-12-05", { ...rules, enabled: false })).toBe(false);
    expect(isBonusDay("2026-12-05", { ...rules, startsOn: null })).toBe(false);
  });

  it("says when it ends", () => {
    expect(bonusDayText("2026-12-09")).toBe("Wed 9 Dec");
    expect(bonusEndsText("2026-12-09", "2026-12-04")).toBe("Ends Wed 9 Dec");
    expect(bonusEndsText("2026-12-09", "2026-12-09")).toBe("Ends today");
    expect(bonusEndsText("2026-12-09", "2026-12-10")).toBe("Ended Wed 9 Dec");
  });
});

describe("validation", () => {
  it("accepts the December defaults", () => {
    expect(launchBonusProblem(rules)).toBeNull();
    expect(bonusTiersProblem(T)).toBeNull();
  });

  it("refuses tiers that don't go up, and an end before the start", () => {
    expect(bonusTiersProblem([{ riders: 10, pesewas: 10_000 }, { riders: 10, pesewas: 15_000 }])).toMatch(/more riders/);
    expect(bonusTiersProblem([{ riders: 10, pesewas: 10_000 }, { riders: 15, pesewas: 10_000 }])).toMatch(/totals/);
    expect(launchBonusProblem({ ...rules, endsOn: "2026-12-01" })).toMatch(/before the first/);
    expect(launchBonusProblem({ ...rules, endsOn: "9 Dec" })).toMatch(/last day/);
  });
});
