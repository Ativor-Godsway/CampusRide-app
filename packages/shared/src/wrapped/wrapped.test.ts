import { describe, expect, it } from "vitest";
import {
  computeWrappedStory,
  rankWrappedRiders,
  storySegment,
  wrappedRideStyle,
  wrappedRiderType,
  wrappedSegment,
  wrappedSettingsProblem,
  wrappedTimeType,
  wrappedTopPlaces,
  wrappedTopRoute,
  type WrappedEnd,
  type WrappedInput,
  type WrappedRequestInput,
  type WrappedTripInput,
} from "./wrapped";
import { ridersLabel, timesWord, wrappedCard, wrappedDate, wrappedSlides } from "./slides";

const place = (name: string, category: WrappedEnd["category"], farEnd: WrappedEnd["farEnd"] = null): WrappedEnd => ({
  key: `place:${name}`,
  name,
  category,
  farEnd,
});
const AKUAFO = place("Akuafo Hall", "HALL");
const LEGON = place("Legon Hall", "HALL");
const VOLTA = place("Volta Hall", "HALL");
const BALME = place("Balme Library", "FACULTY");
const LAW = place("Law Faculty", "FACULTY");
const NIGHT = place("Night Market", "FOOD");
const EVANDY = place("Evandy Hostel", "HOSTEL", "NORTH");
const JNA = place("Jean Nelson Aka Hall", "HALL", "SOUTH");
const MALL = place("Main Gate", "GATE");

let minute = 0;
function req(pickup: WrappedEnd, dropoff: WrappedEnd, hour = 9, day = 23): WrappedRequestInput {
  minute += 1;
  return { at: new Date(Date.UTC(2026, 10, day, hour, minute % 60)), pickup, dropoff };
}
const trip = (over: Partial<WrappedTripInput> = {}): WrappedTripInput => ({
  at: new Date("2026-11-24T10:00:00Z"),
  farePesewas: 700,
  meters: 1500,
  shared: true,
  scheduled: false,
  ...over,
});
const input = (over: Partial<WrappedInput>): WrappedInput => ({
  firstName: "Ama Mensah",
  joinedAt: new Date("2026-11-20T12:00:00Z"),
  riderNumber: 312,
  requests: [],
  trips: [],
  rank: null,
  totalRiders: 987,
  periodStart: new Date("2026-11-22T17:20:05Z"),
  periodEnd: new Date("2026-12-13T17:20:05Z"),
  ...over,
});

describe("time type (Ghana time = UTC)", () => {
  it("splits the day at 10, 14 and 17", () => {
    expect(wrappedTimeType(9)).toBe("EARLY_BIRD");
    expect(wrappedTimeType(10)).toBe("MIDDAY_RUSHER");
    expect(wrappedTimeType(13)).toBe("MIDDAY_RUSHER");
    expect(wrappedTimeType(14)).toBe("AFTERNOON_HUSTLER");
    expect(wrappedTimeType(16)).toBe("AFTERNOON_HUSTLER");
    expect(wrappedTimeType(17)).toBe("LATE_BLOOMER");
    expect(wrappedTimeType(23)).toBe("LATE_BLOOMER");
  });
});

describe("segments", () => {
  it("Believer, Patient One, regular", () => {
    expect(wrappedSegment(1, 0)).toBe("BELIEVER");
    expect(wrappedSegment(5, 1)).toBe("PATIENT"); // 20%
    expect(wrappedSegment(10, 2)).toBe("PATIENT");
    expect(wrappedSegment(10, 3)).toBe("REGULAR"); // 30% is not under 30%
    expect(wrappedSegment(4, 1)).toBe("REGULAR"); // fewer than 5 requests
  });
  it("top 100 riders get the regular story", () => {
    expect(storySegment({ segment: "PATIENT", rank: 40 })).toBe("REGULAR");
    expect(storySegment({ segment: "PATIENT", rank: null })).toBe("PATIENT");
  });
});

describe("rider type", () => {
  it("fewer than 3 requests: Founding Rider", () => {
    expect(wrappedRiderType([req(AKUAFO, BALME), req(AKUAFO, BALME)]).type).toBe("FOUNDING_RIDER");
  });
  it("Scholar when faculties are the largest category", () => {
    expect(wrappedRiderType([req(AKUAFO, BALME), req(AKUAFO, LAW), req(AKUAFO, NIGHT)]).type).toBe("SCHOLAR");
  });
  it("no Scholar when faculties tie with another category", () => {
    const r = [req(AKUAFO, BALME), req(AKUAFO, NIGHT), req(AKUAFO, MALL), req(AKUAFO, place("Bush Canteen", "FOOD")), req(AKUAFO, LAW)];
    // FACULTY 2 = FOOD 2: Foodie (40% ÷ 25%) wins.
    expect(wrappedRiderType(r).type).toBe("FOODIE");
  });
  it("Homebody: going back to their own hall", () => {
    const r = [req(AKUAFO, BALME), req(BALME, AKUAFO), req(NIGHT, AKUAFO), req(AKUAFO, MALL)];
    expect(wrappedRiderType(r).type).toBe("HOMEBODY");
  });
  it("Social Butterfly: other people's halls", () => {
    const r = [req(AKUAFO, LEGON), req(AKUAFO, VOLTA), req(AKUAFO, LEGON), req(AKUAFO, BALME)];
    expect(wrappedRiderType(r).type).toBe("SOCIAL_BUTTERFLY");
  });
  it("Commuter: one end in Diaspora or a hostel, more than half the time", () => {
    const r = [req(JNA, MALL), req(MALL, JNA), req(EVANDY, MALL), req(AKUAFO, MALL)];
    expect(wrappedRiderType(r).type).toBe("COMMUTER");
  });
  it("exactly half is not a majority for Commuter", () => {
    const r = [req(JNA, MALL), req(MALL, JNA), req(AKUAFO, MALL), req(AKUAFO, MALL)];
    expect(wrappedRiderType(r).type).not.toBe("COMMUTER");
  });
  it("Explorer: 6+ different drop-offs", () => {
    const ends = ["A", "B", "C", "D", "E", "F"].map((n) => place(n, "LANDMARK"));
    const res = wrappedRiderType(ends.map((e) => req(AKUAFO, e)));
    expect(res).toEqual({ type: "EXPLORER", distinctPlaces: 6 });
  });
  it("uncategorised pins only: Founding Rider", () => {
    const pin = (n: string): WrappedEnd => ({ key: `label:${n}`, name: n, category: null, farEnd: null });
    expect(wrappedRiderType([req(pin("x"), pin("y")), req(pin("x"), pin("y")), req(pin("x"), pin("y"))]).type).toBe("FOUNDING_RIDER");
  });
});

describe("ride style", () => {
  it("Planner beats everything, then mostly Shared or alone", () => {
    expect(wrappedRideStyle([])).toBeNull();
    expect(wrappedRideStyle([trip(), trip({ shared: false, scheduled: true })])).toBe("THE_PLANNER");
    expect(wrappedRideStyle([trip(), trip(), trip({ shared: false })])).toBe("SQUAD_RIDER");
    expect(wrappedRideStyle([trip({ shared: false }), trip({ shared: false }), trip()])).toBe("SOLO_VIP");
    expect(wrappedRideStyle([trip({ shared: false }), trip()])).toBeNull();
  });
});

describe("top places and route", () => {
  it("counts drop-offs; ties go to the most recent", () => {
    const r = [req(AKUAFO, BALME, 9, 23), req(AKUAFO, NIGHT, 9, 25), req(AKUAFO, BALME, 9, 24), req(AKUAFO, LAW, 9, 23), req(AKUAFO, MALL, 9, 22)];
    expect(wrappedTopPlaces(r)).toEqual([
      { name: "Balme Library", count: 2 },
      { name: "Night Market", count: 1 },
      { name: "Law Faculty", count: 1 },
    ]);
  });
  it("top route skips trips to the same spot", () => {
    expect(wrappedTopRoute([req(AKUAFO, AKUAFO), req(AKUAFO, AKUAFO)])).toBeNull();
    expect(wrappedTopRoute([req(AKUAFO, BALME), req(AKUAFO, BALME), req(BALME, AKUAFO)])).toEqual({
      from: "Akuafo Hall",
      to: "Balme Library",
      count: 2,
    });
  });
});

describe("the story", () => {
  it("no requests: no Wrapped", () => {
    expect(computeWrappedStory(input({}))).toBeNull();
  });

  it("adds up a regular rider", () => {
    const story = computeWrappedStory(
      input({
        requests: [req(AKUAFO, BALME, 8, 23), req(BALME, AKUAFO, 8, 24), req(AKUAFO, BALME, 15, 24)],
        trips: [trip({ farePesewas: 700, meters: 1500 }), trip({ farePesewas: 900, meters: 2400 })],
        rank: 12,
      }),
    )!;
    expect(story).toMatchObject({
      requests: 3,
      completed: 2,
      spentPesewas: 1600,
      activeDays: 2,
      timeType: "EARLY_BIRD",
      segment: "REGULAR",
      rank: 12,
      weeks: 3,
      walkingKm: 3.9,
      walkingMinutes: 47,
      rideStyle: "SQUAD_RIDER",
    });
  });

  it("drops a rank outside the top 100", () => {
    const story = computeWrappedStory(input({ requests: [req(AKUAFO, BALME)], trips: [trip()], rank: 101 }))!;
    expect(story.rank).toBeNull();
  });
});

describe("ranking", () => {
  it("rides, then money, then earliest first trip; riders with none are left out", () => {
    const at = (d: number) => new Date(Date.UTC(2026, 10, d));
    const ranks = rankWrappedRiders([
      { riderId: "a", completed: 3, spentPesewas: 2100, firstCompletedAt: at(24) },
      { riderId: "b", completed: 3, spentPesewas: 2100, firstCompletedAt: at(23) },
      { riderId: "c", completed: 3, spentPesewas: 2500, firstCompletedAt: at(25) },
      { riderId: "d", completed: 5, spentPesewas: 100, firstCompletedAt: at(30) },
      { riderId: "e", completed: 0, spentPesewas: 0, firstCompletedAt: at(30) },
    ]);
    expect([...ranks]).toEqual([
      ["d", 1],
      ["c", 2],
      ["b", 3],
      ["a", 4],
    ]);
  });
});

describe("settings", () => {
  it("checks the title and the end", () => {
    expect(wrappedSettingsProblem({ title: "Semester 1", periodEnd: null })).toBeNull();
    expect(wrappedSettingsProblem({ title: "  ", periodEnd: null })).toMatch(/title/);
    expect(wrappedSettingsProblem({ title: "x".repeat(41), periodEnd: null })).toMatch(/40/);
    expect(wrappedSettingsProblem({ title: "S1", periodEnd: "nope" })).toMatch(/date/);
    expect(wrappedSettingsProblem({ title: "S1", periodEnd: "2026-11-01T00:00:00Z" })).toMatch(/after/);
    expect(wrappedSettingsProblem({ title: "S1", periodEnd: "2026-12-20T00:00:00Z" })).toBeNull();
  });
});

describe("slides and card", () => {
  const regular = computeWrappedStory(
    input({
      requests: [req(AKUAFO, BALME), req(BALME, AKUAFO), req(AKUAFO, BALME)],
      trips: [trip(), trip(), trip()],
      rank: 7,
    }),
  )!;

  it("a top-10 regular rider sees every slide", () => {
    const slides = wrappedSlides(regular, "Semester 1");
    expect(slides.map((s) => s.kind)).toEqual([
      "intro", "riderNumber", "money", "places", "route", "time", "riderType", "walking", "top100", "thanks", "outro",
    ]);
    expect(slides[0]).toMatchObject({ title: "Semester 1.", body: "3 weeks. Here's your ride story." });
    expect(slides[2]).toMatchObject({ title: "3 rides · GH₵21" });
    expect(slides.find((s) => s.kind === "top100")).toMatchObject({ title: "You're #7 out of 950+ riders.", legend: "Top 10. Legend." });
  });

  it("a Believer: tried, no money, no walking, the believer thank-you", () => {
    const story = computeWrappedStory(input({ requests: [req(AKUAFO, BALME), req(AKUAFO, BALME)] }))!;
    const slides = wrappedSlides(story, "Semester 1");
    expect(slides.map((s) => s.kind)).toEqual(["intro", "riderNumber", "tried", "places", "route", "time", "riderType", "thanks", "outro"]);
    expect(slides[2]).toMatchObject({ title: "You tried twice." });
    expect(slides.find((s) => s.kind === "thanks")).toMatchObject({ title: "Thank you for believing." });
  });

  it("a Patient One hears they came back", () => {
    const requests = [1, 2, 3, 4, 5, 6].map((d) => req(AKUAFO, BALME, 9, 22 + d));
    const story = computeWrappedStory(input({ requests, trips: [trip()] }))!;
    expect(wrappedSlides(story, "Semester 1")[2]).toMatchObject({
      kind: "tried",
      title: "6 requests. 1 ride.",
      body: "You still came back on 6 different days. Respect.",
    });
  });

  it("the card never shows money, pickups or the surname", () => {
    const card = wrappedCard(regular, "Semester 1");
    const text = JSON.stringify(card);
    expect(text).not.toContain("GH");
    expect(text).not.toContain("Mensah");
    expect(card.byline).toBe("Ama's ride story");
    expect(card.header).toBe("CampusRide Wrapped · Semester 1");
    expect(card.tiles).toEqual([
      { value: "3", label: "rides" },
      { value: "Balme Library", label: "top destination" },
      { value: "#7", label: "top 100 rider" },
    ]);
  });

  it("a Believer's card counts requests", () => {
    const story = computeWrappedStory(input({ requests: [req(AKUAFO, BALME)] }))!;
    expect(wrappedCard(story, "S1").tiles[0]).toEqual({ value: "1", label: "request" });
  });

  it("small helpers", () => {
    expect(timesWord(1)).toBe("once");
    expect(timesWord(5)).toBe("5 times");
    expect(ridersLabel(42)).toBe("42");
    expect(ridersLabel(1234)).toBe("1,200+");
    expect(wrappedDate("2026-11-22T17:20:05Z")).toBe("Sunday 22 November");
  });
});
