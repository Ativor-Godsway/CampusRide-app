import { describe, expect, it } from "vitest";
import { DEFAULT_SCHEDULE_SETTINGS, SCHEDULE_SETTING_FIELDS, scheduleSettingsProblem } from "@rida/shared";
import { CAR_STATUS_WORDS, carHeadline, carRows, dayTitle, filterCars, handBackWords } from "./Scheduled";
import type { ScheduledCarDetail } from "../api";
import { scheduleValues } from "../screens/ScheduleSettingsCard";

describe("admin: scheduled rides", () => {
  it("lists every car of the day in slot order, with its slot", () => {
    const car = (id: string) => ({ id, status: "OPEN" as const, seats: 2, bookings: 2, cancelled: 0, noShows: 0, driverName: null, acceptedVia: null, offeredAt: null, leaveBy: null, liveReason: null, rideId: null });
    const rows = carRows({
      day: "2026-11-27",
      totals: {} as never,
      slots: [
        { arriveBy: "2026-11-27T09:00:00.000Z", cars: [car("a"), car("b")] },
        { arriveBy: "2026-11-27T09:30:00.000Z", cars: [car("c")] },
      ],
      recent: [],
    });
    expect(rows.map((r) => [r.id, r.arriveBy.slice(11, 16)])).toEqual([
      ["a", "09:00"],
      ["b", "09:00"],
      ["c", "09:30"],
    ]);
    expect(CAR_STATUS_WORDS.LIVE).toBe("Converted to live");
  });

  it("the settings form reads typed numbers, and anything else stops Save", () => {
    const inputs = Object.fromEntries(SCHEDULE_SETTING_FIELDS.map((f) => [f.key, String(DEFAULT_SCHEDULE_SETTINGS[f.key])]));
    expect(scheduleValues(true, true, inputs)).toEqual(DEFAULT_SCHEDULE_SETTINGS);
    expect(scheduleSettingsProblem(scheduleValues(true, false, { ...inputs, slotMinutes: "ten" }))).not.toBeNull();
  });
});

describe("give-backs and take-backs", () => {
  it("in words beside the driver, from the log", () => {
    expect(handBackWords({ givenBack: 2, takenBack: 1 })).toBe("given back 2× · taken back 1×");
    expect(handBackWords({ givenBack: 1 })).toBe("given back 1×");
    expect(handBackWords({})).toBeNull();
  });
});

describe("the Scheduled page: cars with their riders, filters and search", () => {
  const booking = (id: string, name: string, phone: string, status: ScheduledCarDetail["bookings"][number]["status"]): ScheduledCarDetail["bookings"][number] => ({
    id,
    bookedAt: "2026-11-30T07:00:00.000Z",
    arriveBy: "2026-11-30T09:00:00.000Z",
    from: "Akuafo Hall",
    to: "Balme Library",
    seats: 1,
    pricePesewas: 700,
    status,
    statusLabel: status,
    cancelReason: null,
    cancelledAt: null,
    lateCancel: false,
    pickedUpAt: null,
    droppedOffAt: null,
    riderLabel: "Rider 1",
    rider: { id: `u-${id}`, name, phone },
  });
  const car = (id: string, driver: { name: string; phone: string } | null, bookings: ScheduledCarDetail["bookings"]): ScheduledCarDetail => ({
    id,
    arriveBy: "2026-11-30T09:00:00.000Z",
    pickupAround: "2026-11-30T08:44:00.000Z",
    status: driver ? "ACCEPTED" : "OPEN",
    statusLabel: "",
    seats: bookings.length,
    pricePesewas: 700 * bookings.length,
    acceptedAt: null,
    acceptedVia: null,
    givenBack: 0,
    takenBack: 0,
    liveReason: null,
    rideId: null,
    driver: driver ? { id: `d-${id}`, ...driver } : null,
    bookings,
  });
  const cars = [
    car("c1", { name: "Kofi Mensah", phone: "+233241112233" }, [booking("b1", "Ama Owusu", "+233201234567", "ACCEPTED"), booking("b2", "Esi Boateng", "+233551230000", "CANCELLED")]),
    car("c2", null, [booking("b3", "Yaw Darko", "+233271119999", "WAITING")]),
  ];

  it("no filter: every car, all its riders", () => {
    expect(filterCars(cars, { status: null, q: "" }).map((x) => [x.car.id, x.hits.size])).toEqual([
      ["c1", 2],
      ["c2", 1],
    ]);
  });

  it("by status: the car shows (with everyone in it), the matching rider flagged", () => {
    const out = filterCars(cars, { status: "CANCELLED", q: "" });
    expect(out.map((x) => x.car.id)).toEqual(["c1"]);
    expect([...out[0]!.hits]).toEqual(["b2"]);
    expect(out[0]!.car.bookings).toHaveLength(2);
  });

  it("search: rider or driver, by name or phone however it's typed", () => {
    expect(filterCars(cars, { status: null, q: "esi" }).map((x) => [...x.hits])).toEqual([["b2"]]);
    expect(filterCars(cars, { status: null, q: "kofi" }).map((x) => x.car.id)).toEqual(["c1"]);
    expect(filterCars(cars, { status: null, q: "027 111 9999" }).map((x) => x.car.id)).toEqual(["c2"]);
    expect(filterCars(cars, { status: null, q: "+23320123" }).map((x) => [...x.hits])).toEqual([["b1"]]);
    expect(filterCars(cars, { status: "WAITING", q: "kofi" })).toEqual([]);
  });

  it("the car's line and the day titles", () => {
    expect(carHeadline(cars[0]!)).toBe("Arrive by 9:00 AM · pickup ~8:44 AM · 2 seats · GH₵14");
    const now = Date.parse("2026-11-30T10:00:00Z");
    expect(dayTitle("2026-11-30", now)).toBe("Today");
    expect(dayTitle("2026-12-01", now)).toBe("Tomorrow");
    expect(dayTitle("2026-11-29", now)).toBe("Yesterday");
  });
});
