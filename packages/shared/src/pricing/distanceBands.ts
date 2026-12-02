/**
 * Distance-based Shared prices (2026-12-03). A Shared seat costs the price of
 * the band its ROAD distance falls in: the rider's own pickup pin to drop-off
 * pin, measured on CampusRide's campus road graph (CampusRouter, the same one
 * the 2 Dec 2026 launch analysis used). This replaces the flat GH₵7 and the
 * North ↔ South GH₵9 far-trip rule while it is on.
 *
 * Bands, by default:
 *   up to 1.4 km  GH₵8
 *   1.4–2.0 km    GH₵9
 *   2.0–2.7 km    GH₵10
 *   2.7–3.2 km    GH₵12
 *   over 3.2 km   GH₵13
 * A cut-off belongs to the band below it: exactly 1.4 km is GH₵8.
 *
 * Several seats in one booking: 2 seats = 2 × band − GH₵1, 3 seats =
 * 3 × band − GH₵3 (at most 3 seats). Ride alone is not priced here: it stays
 * one price for the whole car (FarePrices.lonePesewas).
 *
 * The server works the price out once, when the ride or scheduled seat is
 * booked, and locks it on the booking; the apps only show the server's quote.
 * Every number here is an admin setting (admin site, Pricing).
 */
import { formatCedis } from "../format/currency";

export interface DistancePricing {
  /** Off: the flat seat prices and the far-trip rule apply (FarePrices). */
  enabled: boolean;
  /** Ascending road-distance cut-offs in metres; one fewer than the bands. */
  cutoffsMeters: number[];
  /** A 1-seat price per band, in pesewas, from the shortest band up. */
  bandPesewas: number[];
  /** Taken off 2 × the band price for a 2-seat booking. */
  seat2DiscountPesewas: number;
  /** Taken off 3 × the band price for a 3-seat booking. */
  seat3DiscountPesewas: number;
}

export const DEFAULT_DISTANCE_PRICING: DistancePricing = {
  enabled: true,
  cutoffsMeters: [1400, 2000, 2700, 3200],
  bandPesewas: [800, 900, 1000, 1200, 1300],
  seat2DiscountPesewas: 100,
  seat3DiscountPesewas: 300,
};

/** The bounds the admin site accepts. */
export const DISTANCE_PRICING_BOUNDS = {
  bands: { min: 1, max: 8 },
  /** 100 m to 20 km. */
  cutoffMeters: { min: 100, max: 20_000 },
  /** GH₵1 to GH₵100 a seat. */
  bandPesewas: { min: 100, max: 10_000 },
  /** GH₵0 to GH₵20 off a booking. */
  discountPesewas: { min: 0, max: 2_000 },
} as const;

/**
 * Road distance when the router finds no route between two pins: the straight
 * line × 1.34 (the median road / straight-line ratio of real campus trips,
 * launch analysis 2 Dec 2026), rounded to a metre.
 */
export const ROAD_OVER_STRAIGHT_LINE = 1.34;

/** Which band (0 = shortest) a road distance falls in. A cut-off belongs to the band below it. */
export function distanceBandIndex(meters: number, cutoffsMeters: readonly number[]): number {
  const m = Math.max(0, Math.round(meters));
  for (let i = 0; i < cutoffsMeters.length; i++) if (m <= cutoffsMeters[i]!) return i;
  return cutoffsMeters.length;
}

/** A Shared booking of `seats` seats (1–3) going `meters` by road. */
export function distanceSharedFare(meters: number, seats: number, pricing: DistancePricing): number {
  const n = Math.min(3, Math.max(1, Math.floor(seats)));
  const band = pricing.bandPesewas[Math.min(distanceBandIndex(meters, pricing.cutoffsMeters), pricing.bandPesewas.length - 1)]!;
  if (n === 1) return band;
  if (n === 2) return Math.max(band, 2 * band - pricing.seat2DiscountPesewas);
  return Math.max(band, 3 * band - pricing.seat3DiscountPesewas);
}

/** Shared for 1, 2 and 3 seats at this distance (index 0 = 1 seat). */
export function distanceSharedBySeats(meters: number, pricing: DistancePricing): [number, number, number] {
  return [distanceSharedFare(meters, 1, pricing), distanceSharedFare(meters, 2, pricing), distanceSharedFare(meters, 3, pricing)];
}

/** The cheapest Shared seat (what "from GH₵8" says). */
export function lowestSharedPesewas(pricing: Pick<DistancePricing, "bandPesewas">): number {
  return Math.min(...pricing.bandPesewas);
}

/**
 * What the apps and the website say a Shared seat costs "from" (GH₵8): the
 * shortest band by default. The exact price of a trip is always the
 * server's quote, shown before booking.
 */
export const SHARED_FROM_PESEWAS = lowestSharedPesewas(DEFAULT_DISTANCE_PRICING);

/** "from GH₵8". */
export const SHARED_FROM_TEXT = `from ${formatCedis(SHARED_FROM_PESEWAS)}`;

/** "1.4 km", "2 km", "850 m". */
export function distanceText(meters: number): string {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  const km = Math.round(meters / 100) / 10;
  return `${km % 1 === 0 ? km.toFixed(0) : km.toFixed(1)} km`;
}

/** "up to 1.4 km", "1.4–2 km", "over 3.2 km" (a single band: "any distance"). */
export function distanceBandLabel(index: number, cutoffsMeters: readonly number[]): string {
  if (cutoffsMeters.length === 0) return "any distance";
  if (index <= 0) return `up to ${distanceText(cutoffsMeters[0]!)}`;
  if (index >= cutoffsMeters.length) return `over ${distanceText(cutoffsMeters[cutoffsMeters.length - 1]!)}`;
  const km = (m: number) => distanceText(m).replace(" km", "");
  return `${km(cutoffsMeters[index - 1]!)}–${km(cutoffsMeters[index]!)} km`;
}

/** Each band as the admin site and the apps list it. */
export function distanceBands(pricing: DistancePricing): Array<{ label: string; onePesewas: number; twoPesewas: number; threePesewas: number }> {
  return pricing.bandPesewas.map((p, i) => {
    const at = i === 0 ? 0 : pricing.cutoffsMeters[i - 1]! + 1;
    return {
      label: distanceBandLabel(i, pricing.cutoffsMeters),
      onePesewas: p,
      twoPesewas: distanceSharedFare(at, 2, pricing),
      threePesewas: distanceSharedFare(at, 3, pricing),
    };
  });
}

/** Why a set of distance prices can't be saved, or null. */
export function distancePricingProblem(p: DistancePricing): string | null {
  const B = DISTANCE_PRICING_BOUNDS;
  const n = p.bandPesewas.length;
  if (n < B.bands.min || n > B.bands.max) return `Have from ${B.bands.min} to ${B.bands.max} bands.`;
  if (p.cutoffsMeters.length !== n - 1) return "Each band but the last needs a cut-off distance.";
  if (!p.bandPesewas.every((v) => Number.isInteger(v) && v >= B.bandPesewas.min && v <= B.bandPesewas.max)) {
    return `Each band price must be from ${formatCedis(B.bandPesewas.min)} to ${formatCedis(B.bandPesewas.max)}.`;
  }
  if (!p.cutoffsMeters.every((v) => Number.isInteger(v) && v >= B.cutoffMeters.min && v <= B.cutoffMeters.max)) {
    return "Each cut-off must be from 0.1 km to 20 km.";
  }
  for (let i = 1; i < p.cutoffsMeters.length; i++) {
    if (p.cutoffsMeters[i]! <= p.cutoffsMeters[i - 1]!) return "Cut-offs must go up: each one longer than the one before.";
  }
  for (let i = 1; i < n; i++) {
    if (p.bandPesewas[i]! < p.bandPesewas[i - 1]!) return "A longer band can't cost less than a shorter one.";
  }
  for (const d of [p.seat2DiscountPesewas, p.seat3DiscountPesewas]) {
    if (!Number.isInteger(d) || d < B.discountPesewas.min || d > B.discountPesewas.max) return "Each seat discount must be from GH₵0 to GH₵20.";
  }
  if (p.seat2DiscountPesewas >= Math.min(...p.bandPesewas)) return "The 2-seat discount must be less than the cheapest band.";
  if (p.seat3DiscountPesewas >= 2 * Math.min(...p.bandPesewas)) return "The 3-seat discount is too big for the cheapest band.";
  return null;
}
