/** The rider app's scenes. Each chain is the real route files, root layout first. */
import { gpsEnd, tripEndParams } from "@rida/shared";
import RootLayout from "../../../apps/rider/app/_layout";
import AuthLayout from "../../../apps/rider/app/auth/_layout";
import WelcomeRoute from "../../../apps/rider/app/auth/welcome";
import PhoneRoute from "../../../apps/rider/app/auth/phone";
import OtpRoute from "../../../apps/rider/app/auth/otp";
import SignupRoute from "../../../apps/rider/app/auth/signup";
import TabsLayout from "../../../apps/rider/app/(tabs)/_layout";
import HomeTab from "../../../apps/rider/app/(tabs)/index";
import RidesTab from "../../../apps/rider/app/(tabs)/rides";
import AccountTab from "../../../apps/rider/app/(tabs)/account";
import SafetyRoute from "../../../apps/rider/app/safety";
import ProfileRoute from "../../../apps/rider/app/profile";
import NotificationsRoute from "../../../apps/rider/app/notifications";
import LicensesRoute from "../../../apps/rider/app/licenses";
import PlanYourRide from "../../../apps/rider/app/ride/location";
import ChooseRide from "../../../apps/rider/app/ride/type";
import PickOnMap from "../../../apps/rider/app/ride/pick";
import DeleteAccountRoute from "../../../apps/rider/app/delete-account";
import WrappedRoute from "../../../apps/rider/app/wrapped";
import { wrappedSlides, type WrappedResponse, type WrappedStory } from "@rida/shared";
import { boot, refuse, type Routes, type Scene } from "./core";
import {
  appMinVersions,
  driver,
  place,
  places,
  rider,
  riderActiveRide,
  riderHistory,
  riderRides,
  riderSearching,
  riderTrip,
  riderTripCancelled,
  riderTripCompleted,
  riderTripDriverAt,
  roadRoute,
  zones,
} from "./data";

/** What every signed-in rider screen asks for. */
const signedIn: Routes = {
  "GET /zones": { zones },
  "GET /places": { places },
  "GET /rides/active": { ride: null },
  "GET /rides/mine": { rides: riderRides, nextCursor: null, hasMore: false },
  "PUT /me/push-token": { ok: true },
  // CampusRide Wrapped: off unless a scene turns it on.
  "GET /me/wrapped": { enabled: false },
  "POST /routes/legs": (body) =>
    roadRoute((body as { points: { latitude: number; longitude: number }[] }).points),
  // The server's prices for this trip: Shared by seats (2026-11-26), Ride alone.
  // A short trip priced by road distance (2026-12-03): GH₵8 a seat, 2 seats GH₵15, 3 seats GH₵21.
  "POST /rides/quote": { fares: { SHARED: 800, LONE: 1500 }, sharedBySeats: [800, 1500, 2100], farTrip: false, pricing: "DISTANCE", distanceMeters: 1250 },
};

// Standing at Akuafo Hall, going to Balme Library.
const here = place("Akuafo Hall");
const pickup = gpsEnd({ latitude: here.latitude, longitude: here.longitude }, places);
const dropoff = place("Balme Library");
const routeParams = {
  ...tripEndParams("pickup", pickup),
  ...tripEndParams("dropoff", {
    kind: "place",
    latitude: dropoff.latitude,
    longitude: dropoff.longitude,
    label: dropoff.name,
    placeId: dropoff.id,
  }),
};
// ─── CampusRide Wrapped: one made-up rider per segment ─────────────────────
const wrappedBase: WrappedStory = {
  firstName: "Ama",
  joinedAt: "2026-11-20T12:00:00.000Z",
  riderNumber: 312,
  weeks: 3,
  requests: 14,
  completed: 11,
  spentPesewas: 8200,
  activeDays: 9,
  topPlaces: [
    { name: "Balme Library", count: 6 },
    { name: "Night Market", count: 4 },
    { name: "Akuafo Hall", count: 3 },
  ],
  topRoute: { from: "Akuafo Hall", to: "Balme Library", count: 5 },
  timeType: "EARLY_BIRD",
  riderType: "SCHOLAR",
  distinctPlaces: 4,
  rideStyle: "SQUAD_RIDER",
  segment: "REGULAR",
  rank: null,
  totalRiders: 987,
  walkingKm: 14.2,
  walkingMinutes: 170,
};
const wrappedStories: Record<string, WrappedStory> = {
  "a-believer": {
    ...wrappedBase,
    firstName: "Esi",
    segment: "BELIEVER",
    requests: 2,
    completed: 0,
    spentPesewas: 0,
    activeDays: 2,
    riderType: "FOUNDING_RIDER",
    timeType: "MIDDAY_RUSHER",
    rideStyle: null,
    walkingKm: 0,
    walkingMinutes: 0,
    topPlaces: [{ name: "University of Ghana Business School", count: 2 }],
    topRoute: { from: "Volta Hall", to: "University of Ghana Business School", count: 2 },
  },
  "b-patient": {
    ...wrappedBase,
    firstName: "Kwame",
    segment: "PATIENT",
    requests: 12,
    completed: 2,
    spentPesewas: 1400,
    activeDays: 7,
    riderType: "COMMUTER",
    timeType: "AFTERNOON_HUSTLER",
    rideStyle: "SOLO_VIP",
    walkingKm: 3.1,
    walkingMinutes: 37,
    topPlaces: [
      { name: "Jean Nelson Aka Hall", count: 5 },
      { name: "Main Gate", count: 4 },
    ],
    topRoute: { from: "Jean Nelson Aka Hall", to: "Main Gate", count: 4 },
  },
  "c-regular": wrappedBase,
  "top10": { ...wrappedBase, riderType: "FOODIE", timeType: "LATE_BLOOMER", rank: 7, completed: 23, spentPesewas: 17100, rideStyle: "THE_PLANNER" },
};
const wrappedAnswer = (story: WrappedStory): WrappedResponse => ({
  enabled: true,
  title: "Semester 1",
  story,
  share: { imageUrl: "https://api.campusride.app/wrapped/x/card.png", pageUrl: "https://api.campusride.app/w/x" },
});
const wrappedScenes: Scene[] = Object.entries(wrappedStories).flatMap(([segment, story]) =>
  wrappedSlides(story, "Semester 1").map(
    (slide, i): Scene => ({
      name: `wrapped-${segment}-${String(i + 1).padStart(2, "0")}-${slide.kind}`,
      note: "still: no animation, no auto-advance",
      user: rider,
      routes: { ...signedIn, "GET /me/wrapped": wrappedAnswer(story) },
      chain: [RootLayout, WrappedRoute],
      pathname: "/wrapped",
      params: { start: String(i), still: "1" },
      settleMs: 2500,
    }),
  ),
);

const CODE_FIELD = "Verification code, 6 digits";
const otp = (extra: Partial<Scene>): Scene => ({
  name: "otp",
  user: null,
  routes: { "POST /auth/request-otp": { ok: true } },
  chain: [RootLayout, AuthLayout, OtpRoute],
  pathname: "/auth/otp",
  params: { phone: rider.phone },
  ...extra,
});
/** Choose a ride reopened on Ama's request, still searching (`openCancel`: on its cancel steps). */
const searching = (extra: Partial<Scene>, openCancel = false): Scene => ({
  name: "searching",
  note: "map: grey box (the pickup's pulse rings are drawn on the map)",
  user: rider,
  routes: { ...signedIn, [`GET /rides/${riderSearching.ride.id}`]: riderSearching },
  chain: [RootLayout, ChooseRide],
  pathname: "/ride/type",
  params: {
    ...routeParams,
    rideId: riderSearching.ride.id,
    ...(openCancel ? { openCancel: "1" } : {}),
  },
  position: here,
  ...extra,
});
/** What the server says about Ama's search (GET /rides/:id/search-status): real-looking counts. */
const searchStatus = (over: Record<string, unknown> = {}) => ({
  status: {
    rideId: riderSearching.ride.id,
    searchStartedAt: null,
    driversOffered: 3,
    driversWithIt: 3,
    scope: "nearby",
    carsChecked: 5,
    nearestFreeCarMeters: 300,
    driversOnTrips: null,
    firstInLine: true,
    usualWait: { fromMinutes: 1, toMinutes: 3 },
    freeWaitSeconds: 150,
    cars: [
      { key: "car-a", latitude: here.latitude + 0.0024, longitude: here.longitude + 0.0008, heading: 200 },
      { key: "car-b", latitude: here.latitude - 0.003, longitude: here.longitude - 0.0021, heading: 40 },
    ],
    ...over,
  },
});
/** Ama's search, `ago` ms in (the checklist's step), with this status (null: an old server, none). */
const searchingAt = (name: string, ago: number, status: object | null = searchStatus(), extra: Partial<Scene> = {}) =>
  searching({
    name,
    routes: {
      ...signedIn,
      [`GET /rides/${riderSearching.ride.id}`]: {
        ...riderSearching,
        ride: { ...riderSearching.ride, broadcastStartedAt: new Date(Date.now() - ago), createdAt: new Date(Date.now() - ago) },
      },
      ...(status ? { [`GET /rides/${riderSearching.ride.id}/search-status`]: status } : {}),
    },
    ...extra,
  });

/** Ama's ride with Kwame (riderTrip), with one GPS fix from him so there's an ETA. */
const trip = (stage: "coming" | "arrived" | "onboard", extra: Partial<Scene>): Scene => {
  const live = riderTrip(stage);
  return {
    name: `trip-${stage}`,
    note: "map: grey box (the car glides on the map)",
    user: rider,
    routes: { ...signedIn, [`GET /rides/${live.ride.id}`]: live },
    chain: [RootLayout, ChooseRide],
    pathname: "/ride/type",
    params: { ...routeParams, rideId: live.ride.id },
    position: here,
    socket: riderTripDriverAt(stage),
    ...extra,
  };
};

/** The trip is over: Choose a ride reopened on it, under its end-of-trip sheet. */
const ended = (
  name: string,
  answer: { ride: { id: string } },
  extra: Partial<Scene> = {},
): Scene => ({
  name,
  note: "map: grey box",
  user: rider,
  routes: {
    ...signedIn,
    [`GET /rides/${answer.ride.id}`]: answer,
    "POST /ratings": { rating: {} },
  },
  chain: [RootLayout, ChooseRide],
  pathname: "/ride/type",
  params: { ...routeParams, rideId: answer.ride.id },
  position: here,
  ...extra,
});

const scenes: Scene[] = [
  {
    name: "welcome",
    user: null,
    chain: [RootLayout, AuthLayout, WelcomeRoute],
    pathname: "/auth/welcome",
  },
  {
    name: "phone",
    user: null,
    chain: [RootLayout, AuthLayout, PhoneRoute],
    pathname: "/auth/phone",
  },
  {
    name: "phone-typed",
    user: null,
    chain: [RootLayout, AuthLayout, PhoneRoute],
    pathname: "/auth/phone",
    steps: [{ type: "Phone number", text: "548608146" }],
  },
  otp({ name: "otp" }),
  otp({ name: "otp-typing", steps: [{ type: CODE_FIELD, text: "4166" }] }),
  otp({
    name: "otp-error",
    routes: {
      "POST /auth/request-otp": { ok: true },
      "POST /auth/verify-code": refuse(400, `Invalid or missing OTP for ${rider.phone}`),
    },
    steps: [{ type: CODE_FIELD, text: "416641" }],
  }),
  {
    name: "name-step",
    user: null,
    chain: [RootLayout, AuthLayout, SignupRoute],
    pathname: "/auth/signup",
    params: { phone: rider.phone, verifiedToken: "verified" },
  },
  {
    name: "terms-confirmation",
    note: "an account from before sign-up asked: over every screen until confirmed",
    user: { ...rider, ageConfirmedAt: null, termsAcceptedAt: null, termsVersion: null },
    routes: signedIn,
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "role-mismatch",
    note: "a driver's number signed in to the rider app",
    user: driver(false),
    routes: signedIn,
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
  },
  {
    name: "home",
    note: "map: grey box",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "home-no-recents",
    note: "map: grey box; a first-time rider sees popular places",
    user: rider,
    routes: { ...signedIn, "GET /rides/mine": { rides: [], nextCursor: null, hasMore: false } },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "home-location-off",
    note: "map: grey box (centred on campus)",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    locationOff: true,
  },
  {
    name: "home-active-ride",
    note: "map: grey box; no live ETA on the web (it comes from the driver's pings)",
    user: rider,
    routes: { ...signedIn, "GET /rides/active": { ride: riderActiveRide } },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "update-required",
    note: "this version is below the server's minimum: covers every screen, no way past",
    user: rider,
    routes: { ...signedIn, "GET /app/min-version": appMinVersions("rider") },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "update-required-no-link",
    note: "no store link set (the App Store listing doesn't exist yet)",
    user: rider,
    routes: { ...signedIn, "GET /app/min-version": appMinVersions("rider", null) },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "update-held-active-ride",
    note: "an update is due but the rider has a ride going on: no screen until it ends",
    user: rider,
    routes: {
      ...signedIn,
      "GET /rides/active": { ride: riderActiveRide },
      "GET /app/min-version": appMinVersions("rider"),
    },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "plan-your-ride",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, PlanYourRide],
    pathname: "/ride/location",
    position: here,
  },
  {
    name: "plan-your-ride-results",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, PlanYourRide],
    pathname: "/ride/location",
    position: here,
    steps: [{ type: "Drop-off", text: "bal" }],
  },
  {
    name: "plan-your-ride-no-results",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, PlanYourRide],
    pathname: "/ride/location",
    position: here,
    steps: [{ type: "Drop-off", text: "xyz" }],
  },
  {
    name: "plan-your-ride-outside",
    note: "standing at Accra Mall, outside the campus area",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, PlanYourRide],
    pathname: "/ride/location",
    position: { latitude: 5.6219, longitude: -0.1736 },
  },
  {
    name: "choose-a-ride",
    note: "map: grey box; sheet drawn still, without dragging",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, ChooseRide],
    pathname: "/ride/type",
    params: { ...routeParams, from: "plan" },
    position: here,
  },
  ...(
    [
      ["choose-a-ride-2-seats", [{ press: "shared-seats-plus" }, { wait: 600 }]],
      ["choose-a-ride-3-seats-hint", [{ press: "shared-seats-plus" }, { press: "shared-seats-plus" }, { press: "shared-seats-plus" }, { wait: 600 }]],
      ["choose-a-ride-alone", [{ press: "Ride alone" }, { wait: 600 }]],
      ["choose-a-ride-alone-3", [{ press: "Ride alone" }, { press: "lone-people-plus" }, { press: "lone-people-plus" }, { wait: 600 }]],
    ] as const
  ).map(
    ([name, steps]): Scene => ({
      name,
      note: "map: grey box",
      user: rider,
      routes: signedIn,
      chain: [RootLayout, ChooseRide],
      pathname: "/ride/type",
      params: { ...routeParams, from: "plan" },
      position: here,
      steps: [...steps],
    }),
  ),
  {
    name: "choose-a-ride-far",
    note: "map: grey box; a North ↔ South trip",
    user: rider,
    routes: { ...signedIn, "POST /rides/quote": { fares: { SHARED: 1300, LONE: 1500 }, sharedBySeats: [1300, 2500, 3600], farTrip: false, pricing: "DISTANCE", distanceMeters: 3400 } },
    chain: [RootLayout, ChooseRide],
    pathname: "/ride/type",
    params: { ...routeParams, from: "plan" },
    position: here,
  },
  {
    name: "choose-a-ride-note",
    note: "map: grey box; no keyboard on the web",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, ChooseRide],
    pathname: "/ride/type",
    params: { ...routeParams, from: "plan" },
    position: here,
    steps: [
      { press: "Add a note for your driver" },
      { type: "Note for driver", text: "At the main gate, blue shirt" },
    ],
  },
  searchingAt("search-1-sending", 1_000),
  searchingAt("search-2-finding", 12_000),
  searchingAt("search-3-checking", 30_000),
  searchingAt("search-4-waiting", 75_000),
  searchingAt("search-5-finishing-trips", 175_000, searchStatus({ driversOnTrips: "nearby", nearestFreeCarMeters: null })),
  searchingAt("search-campus-wide", 75_000, searchStatus({ scope: "campus", driversOffered: 1, carsChecked: 1, nearestFreeCarMeters: 1200 })),
  searchingAt("search-old-server", 75_000, null),
  searchingAt("cancel-confirm", 40_000, searchStatus(), {
    params: { ...routeParams, rideId: riderSearching.ride.id, openCancel: "1" },
  }),
  searchingAt("cancel-reason", 40_000, searchStatus(), {
    params: { ...routeParams, rideId: riderSearching.ride.id, openCancel: "1" },
    steps: [{ press: "Cancel request" }, { press: "Changed plans" }],
  }),
  searching({
    name: "no-drivers",
    routes: {
      ...signedIn,
      [`GET /rides/${riderSearching.ride.id}`]: {
        ...riderSearching,
        ride: {
          ...riderSearching.ride,
          status: "AWAITING_RIDER_DECISION",
          decisionStartedAt: new Date(),
        },
      },
    },
  }),
  trip("coming", { name: "driver-on-the-way" }),
  trip("arrived", { name: "driver-arrived" }),
  trip("onboard", { name: "in-ride-shared" }),
  trip("coming", {
    name: "safety-sheet",
    steps: [{ press: "Safety: share your trip or call emergency services" }],
  }),
  trip("coming", {
    name: "safety-sheet-no-contact",
    user: { ...rider, emergencyContactName: null, emergencyContactPhone: null },
    steps: [{ press: "Safety: share your trip or call emergency services" }],
  }),
  ended("trip-complete", riderTripCompleted()),
  ended("trip-complete-4-stars", riderTripCompleted(), { steps: [{ press: "4 stars" }] }),
  ended("trip-complete-2-stars", riderTripCompleted(), { steps: [{ press: "2 stars" }] }),
  ended("trip-cancelled", riderTripCancelled),
  {
    name: "rides",
    user: rider,
    routes: {
      ...signedIn,
      "GET /rides/mine": { rides: riderHistory, nextCursor: null, hasMore: false },
    },
    chain: [RootLayout, TabsLayout, RidesTab],
    pathname: "/rides",
  },
  {
    name: "rides-empty",
    user: rider,
    routes: { ...signedIn, "GET /rides/mine": { rides: [], nextCursor: null, hasMore: false } },
    chain: [RootLayout, TabsLayout, RidesTab],
    pathname: "/rides",
  },
  {
    name: "account",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, TabsLayout, AccountTab],
    pathname: "/account",
  },
  {
    name: "home-wrapped",
    note: "map: grey box",
    user: rider,
    routes: { ...signedIn, "GET /me/wrapped": wrappedAnswer(wrappedBase) },
    chain: [RootLayout, TabsLayout, HomeTab],
    pathname: "/",
    position: here,
  },
  {
    name: "account-wrapped",
    user: rider,
    routes: { ...signedIn, "GET /me/wrapped": wrappedAnswer(wrappedBase) },
    chain: [RootLayout, TabsLayout, AccountTab],
    pathname: "/account",
  },
  ...wrappedScenes,
  {
    name: "safety-screen",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, SafetyRoute],
    pathname: "/safety",
  },
  {
    name: "safety-screen-no-contact",
    user: { ...rider, emergencyContactName: null, emergencyContactPhone: null },
    routes: signedIn,
    chain: [RootLayout, SafetyRoute],
    pathname: "/safety",
  },
  {
    name: "profile-edit",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, ProfileRoute],
    pathname: "/profile",
  },
  {
    name: "pick-on-map",
    note: "map: grey box",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, PickOnMap],
    pathname: "/ride/pick",
    params: { ...routeParams, field: "dropoff" },
    position: here,
  },
  {
    name: "delete-account",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, DeleteAccountRoute],
    pathname: "/delete-account",
  },
  {
    name: "licenses",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, LicensesRoute],
    pathname: "/licenses",
  },
  {
    name: "notifications",
    note: "as on a phone that hasn't been asked yet",
    user: rider,
    routes: signedIn,
    chain: [RootLayout, NotificationsRoute],
    pathname: "/notifications",
    pushUndetermined: true,
  },
];

boot(scenes);
