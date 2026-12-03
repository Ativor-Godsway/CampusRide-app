import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISTANCE_PRICING,
  distanceBandIndex,
  distanceBandLabel,
  distanceBands,
  distancePricingProblem,
  distanceSharedBySeats,
  distanceSharedFare,
  distanceText,
  lowestSharedPesewas,
} from "./distanceBands";

const P = DEFAULT_DISTANCE_PRICING;
const one = (m: number) => distanceSharedFare(m, 1, P);

describe("distance bands (defaults)", () => {
  it("are 8 / 9 / 10 / 12 / 13 at 1.4 / 2.0 / 2.7 / 3.2 km", () => {
    expect(P.cutoffsMeters).toEqual([1400, 2000, 2700, 3200]);
    expect(P.bandPesewas).toEqual([800, 900, 1000, 1200, 1300]);
  });

  it.each([
    [0, 800],
    [400, 800],
    [1399, 800],
    [1400, 800],
    [1401, 900],
    [2000, 900],
    [2001, 1000],
    [2700, 1000],
    [2701, 1200],
    [3200, 1200],
    [3201, 1300],
    [4220, 1300],
    [20_000, 1300],
  ])("%i m by road → %i pesewas (a cut-off belongs to the band below)", (meters, price) => {
    expect(one(meters)).toBe(price);
  });

  it("rounds a fractional distance to the metre before banding", () => {
    expect(distanceBandIndex(1400.4, P.cutoffsMeters)).toBe(0);
    expect(distanceBandIndex(1400.6, P.cutoffsMeters)).toBe(1);
  });

  it("2 seats = 2 × band − GH₵1, 3 seats = 3 × band − GH₵3", () => {
    expect(distanceSharedBySeats(1000, P)).toEqual([800, 1500, 2100]);
    expect(distanceSharedBySeats(1800, P)).toEqual([900, 1700, 2400]);
    expect(distanceSharedBySeats(2500, P)).toEqual([1000, 1900, 2700]);
    expect(distanceSharedBySeats(3000, P)).toEqual([1200, 2300, 3300]);
    expect(distanceSharedBySeats(3500, P)).toEqual([1300, 2500, 3600]);
  });

  it("caps a booking at 3 seats and treats less than 1 as 1", () => {
    expect(distanceSharedFare(3500, 4, P)).toBe(3600);
    expect(distanceSharedFare(3500, 0, P)).toBe(1300);
  });

  it("from GH₵8", () => {
    expect(lowestSharedPesewas(P)).toBe(800);
  });

  it("labels each band", () => {
    expect([0, 1, 2, 3, 4].map((i) => distanceBandLabel(i, P.cutoffsMeters))).toEqual([
      "up to 1.4 km",
      "1.4–2 km",
      "2–2.7 km",
      "2.7–3.2 km",
      "over 3.2 km",
    ]);
    expect(distanceBands(P).map((b) => [b.onePesewas, b.twoPesewas, b.threePesewas])).toEqual([
      [800, 1500, 2100],
      [900, 1700, 2400],
      [1000, 1900, 2700],
      [1200, 2300, 3300],
      [1300, 2500, 3600],
    ]);
    expect(distanceText(850)).toBe("850 m");
    expect(distanceText(2049)).toBe("2 km");
  });
});

describe("distancePricingProblem", () => {
  it("accepts the defaults", () => {
    expect(distancePricingProblem(P)).toBeNull();
  });

  it("refuses cut-offs that don't go up, a cheaper longer band, a missing cut-off", () => {
    expect(distancePricingProblem({ ...P, cutoffsMeters: [1400, 1400, 2700, 3200] })).toMatch(/go up/);
    expect(distancePricingProblem({ ...P, bandPesewas: [800, 900, 1000, 900, 1300] })).toMatch(/can't cost less/);
    expect(distancePricingProblem({ ...P, cutoffsMeters: [1400, 2000, 2700] })).toMatch(/cut-off/);
    expect(distancePricingProblem({ ...P, bandPesewas: [50, 900, 1000, 1200, 1300] })).toMatch(/band price/);
    expect(distancePricingProblem({ ...P, seat2DiscountPesewas: 800 })).toMatch(/2-seat/);
  });
});
