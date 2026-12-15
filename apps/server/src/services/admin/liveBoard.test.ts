import { describe, expect, it } from "vitest";
import { liveTripCounts } from "./liveBoard";

/** Admin Live's "2 on board · 1 to pick up" (services/admin/liveBoard.ts): who is in a car right now, in seats. */
describe("liveTripCounts", () => {
  it("counts picked-up seats and seats still to pick up; never dropped-off or cancelled (no-show) ones", () => {
    const counts = liveTripCounts(
      [
        { status: "PICKED_UP", seats: 2 },
        { status: "WAITING", seats: 1 },
        { status: "ARRIVED", seats: 1 },
        { status: "DROPPED_OFF", seats: 1 },
        { status: "DROPPED_OFF", seats: 1 },
        { status: "CANCELLED", seats: 1 },
      ],
      { status: "IN_PROGRESS", occupancy: 7 },
    );
    expect(counts).toEqual({ onBoard: 2, toPickUp: 2 });
  });

  it("everyone dropped off but the trip still open: nobody", () => {
    expect(liveTripCounts([{ status: "DROPPED_OFF" }, { status: "CANCELLED" }], { status: "IN_PROGRESS", occupancy: 4 })).toEqual({ onBoard: 0, toPickUp: 0 });
  });

  it("a trip with no seat rows (older rows): its own riders, by the trip's state", () => {
    expect(liveTripCounts([], { status: "MATCHED", occupancy: 2 })).toEqual({ onBoard: 0, toPickUp: 2 });
    expect(liveTripCounts([], { status: "IN_PROGRESS", occupancy: 1 })).toEqual({ onBoard: 1, toPickUp: 0 });
  });
});
