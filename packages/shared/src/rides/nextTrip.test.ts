import { describe, expect, it } from "vitest";
import {
  nextTripEstimate,
  nextTripOfferLine,
  nextTripRiderEta,
  parseRiderNextTrip,
  queuedNextTripLine,
} from "./nextTrip";
import { parseRideSearchStatus } from "./searchStatus";

const PICKUP = { latitude: 5.651, longitude: -0.187 };
const NEAR_PICKUP = { latitude: 5.6512, longitude: -0.1871 };
const FAR = { latitude: 5.64, longitude: -0.195 };

describe("nextTripEstimate", () => {
  it("the trip ends at its last stop, and that end is what counts — not where the driver is now", () => {
    // Driver far away now, but their trip ends next to the pickup.
    const endsNear = nextTripEstimate({ from: FAR, pickups: [], dropoffs: [NEAR_PICKUP] }, PICKUP);
    // Driver at the pickup now, but their trip ends far away.
    const endsFar = nextTripEstimate({ from: PICKUP, pickups: [], dropoffs: [FAR] }, PICKUP);
    expect(endsNear.tripEnd).toEqual(NEAR_PICKUP);
    expect(endsFar.tripEnd).toEqual(FAR);
    expect(endsNear.toPickupMeters).toBeLessThan(endsFar.toPickupMeters);
  });

  it("the minutes include the rest of the current trip, then the drive to the pickup (at least 1)", () => {
    const short = nextTripEstimate({ from: PICKUP, pickups: [], dropoffs: [NEAR_PICKUP] }, PICKUP);
    const long = nextTripEstimate({ from: FAR, pickups: [FAR], dropoffs: [NEAR_PICKUP] }, PICKUP);
    expect(short.minutesToPickup).toBeGreaterThanOrEqual(1);
    expect(long.minutesToPickup).toBeGreaterThan(short.minutesToPickup);
  });

  it("nothing left on the trip: from where the driver is", () => {
    const e = nextTripEstimate({ from: FAR, pickups: [], dropoffs: [] }, PICKUP);
    expect(e.tripEnd).toEqual(FAR);
    expect(e.minutesToPickup).toBeGreaterThanOrEqual(1);
  });
});

describe("wording", () => {
  it("offer, queued card and rider lines", () => {
    expect(nextTripOfferLine({ farePesewas: 700, minutesToPickup: 8.6 })).toBe("GH₵7 · About 9 min to pickup");
    expect(queuedNextTripLine({ pickupName: "Balme Library", dropoffName: "Night Market", farePesewas: 700 })).toBe(
      "Next: Balme Library → Night Market · GH₵7",
    );
    expect(nextTripRiderEta({ minutesToPickup: 0.2 })).toBe("About 1 min");
  });
});

describe("the rider's search status", () => {
  it("reads nextTrip, and leaves it null when absent or junk", () => {
    expect(parseRiderNextTrip({ minutesToPickup: 6.4 })).toEqual({ minutesToPickup: 6 });
    expect(parseRiderNextTrip({ minutesToPickup: "6" })).toBeNull();
    expect(parseRiderNextTrip(null)).toBeNull();
    expect(parseRideSearchStatus({ rideId: "r1", nextTrip: { minutesToPickup: 4 } })?.nextTrip).toEqual({ minutesToPickup: 4 });
    expect(parseRideSearchStatus({ rideId: "r1" })?.nextTrip).toBeNull();
  });
});
