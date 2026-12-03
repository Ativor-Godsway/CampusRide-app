import type {
  BalanceEntryKind,
  CommissionPaymentStatus,
  DriverCancelReason,
  LastCredit,
  LatLng,
  MomoNetwork,
  NextTripState,
  QueuedNextTrip,
  PassengerStatus,
  PaystackQuote,
  Ride,
  RidePinFields,
  RideSource,
  RideType,
  UndoableStep,
  Zone,
} from "@rida/shared";
import { asArray, readList, type DriverBonusToday, type SeatWait } from "@rida/shared";
import { api } from "../auth/apiClient";
import { errorStatus } from "../auth/errorMessage";

export interface DriverProfile {
  id: string;
  userId: string;
  carMake: string | null;
  carModel: string | null;
  carColor: string | null;
  plate: string | null;
  isApproved: boolean;
  isOnline: boolean;
  currentZoneId: string | null;
}

export interface RideWithZones extends Ride {
  pickupZone: Zone;
  dropoffZone: Zone;
  /** Phase 6b-3: each passenger's own zone names, for the per-passenger driving view. */
  passengers: PassengerInCar[];
  /**
   * Phase 4: the ride owner's contact details, so the driver can call them at
   * pickup. Present only on the driver's own ACTIVE ride. Null on a LONE ride
   * whose owner record could not be read.
   */
  riderName?: string | null;
  riderPhone?: string | null;
}

export interface SubmitDriverProfileInput {
  carMake: string;
  carModel: string;
  carColor: string;
  plate: string;
  /** The Cloudinary URL from uploadDriverPhoto; required by onboarding. */
  photoUrl?: string;
}

/** Submit / update the driver's car details and photo (POST /driver/profile). */
export async function submitDriverProfile(input: SubmitDriverProfileInput): Promise<DriverProfile> {
  const res = await api.post<{ driver: DriverProfile }>("/driver/profile", input);
  return res.data.driver;
}

/** Full driver profile (name from User + vehicle/photo from Driver). */
export interface DriverProfileFull {
  name: string;
  phone: string;
  carMake: string | null;
  carModel: string | null;
  carColor: string | null;
  plate: string | null;
  photoUrl: string | null;
  isApproved: boolean;
  isOnline: boolean;
}

/**
 * Partial profile edit. Every provided field must be non-empty (the server
 * rejects empty name and empty vehicle fields). Omitted fields are left as-is.
 */
export interface UpdateDriverProfileInput {
  name?: string;
  carMake?: string;
  carModel?: string;
  carColor?: string;
  plate?: string;
  photoUrl?: string;
}

/** Patch the driver's profile (PATCH /driver/profile). Caller should refreshMe() after. */
export async function updateDriverProfile(
  input: UpdateDriverProfileInput,
): Promise<DriverProfileFull> {
  const res = await api.patch<{ profile: DriverProfileFull }>("/driver/profile", input);
  return res.data.profile;
}

/**
 * Set the driver online/offline and optionally update their current zone.
 * With `position`, the server checks it and decides the zone itself; off
 * campus it refuses to go online (403, code OUTSIDE_SERVICE_AREA).
 */
export async function setDriverAvailability(
  isOnline: boolean,
  zoneId?: string,
  options?: { timeoutMs?: number; position?: LatLng | null },
): Promise<DriverProfile> {
  const position = options?.position;
  const res = await api.patch<{ driver: DriverProfile }>(
    "/driver/availability",
    {
      isOnline,
      ...(zoneId !== undefined ? { zoneId } : {}),
      ...(position ? { latitude: position.latitude, longitude: position.longitude } : {}),
    },
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data.driver;
}

/**
 * Move an ONLINE driver's current zone as they drive (PATCH /driver/zone).
 * null clears it (outside the service area: no requests). Never changes
 * online status: the server answers 409 if the driver is offline. With
 * `position`, the server checks it and decides the zone itself.
 */
export async function updateDriverZone(zoneId: string | null, position?: LatLng | null): Promise<void> {
  await api.patch("/driver/zone", {
    zoneId,
    ...(position ? { latitude: position.latitude, longitude: position.longitude } : {}),
  });
}

/** Returns the driver's currently active ride (MATCHED/ARRIVED/IN_PROGRESS) or null. */
export interface RateableRider {
  riderId: string;
  name: string;
  /** Stars this driver has already given, or null if not rated yet. */
  stars: number | null;
}

/** The riders on a completed ride that this driver may rate. */
export async function getRateableRiders(rideId: string): Promise<RateableRider[]> {
  const res = await api.get<{ riders: RateableRider[] }>(`/rides/${rideId}/rateable-riders`);
  return readList<RateableRider>(res.data, "riders");
}

/** Driver rates one of their completed ride's riders. Upserts. */
export async function rateRider(input: {
  rideId: string;
  riderId: string;
  stars: number;
  comment?: string;
}): Promise<void> {
  await api.post("/ratings/rider", input);
}

/**
 * Explicitly decline a broadcast ride — tapped Decline, or let the offer's
 * countdown run out (recorded for stats, never a penalty). Hides it from
 * THIS driver for good without withdrawing it from anyone else. Idempotent.
 */
export async function rejectRide(
  rideId: string,
  reason: "DECLINED" | "TIMED_OUT" = "DECLINED",
  options?: { timeoutMs?: number },
): Promise<void> {
  await api.post(
    `/rides/${rideId}/reject`,
    { reason },
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
}

export async function getDriverActiveRide(): Promise<RideWithZones | null> {
  const res = await api.get<{ ride: RideWithZones | null }>("/driver/rides/active");
  const ride = res.data?.ride;
  return ride ? { ...ride, passengers: asArray(ride.passengers) } : null;
}

/** Atomically claim a REQUESTED ride. Throws with status 409 if already claimed. */
/** Where the driver took a request from (saved for analysis; servers before 2026-11-25 ignore it). */
export type AcceptSource = "POPUP" | "LIST" | "BOARD";

export async function driverClaimRide(rideId: string, options?: { timeoutMs?: number; source?: AcceptSource }): Promise<Ride> {
  const res = await api.post<{ ride: Ride }>(
    `/rides/${rideId}/claim`,
    options?.source ? { source: options.source } : undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data.ride;
}

/** Mark MATCHED → ARRIVED (driver reached pickup zone). */
export async function driverMarkArrived(rideId: string): Promise<Ride> {
  const res = await api.post<{ ride: Ride }>(`/rides/${rideId}/arrived`);
  return res.data.ride;
}

/** Depart with the rider: ARRIVED → IN_PROGRESS. */
export async function driverDepart(rideId: string): Promise<Ride> {
  const res = await api.post<{ ride: Ride }>(`/rides/${rideId}/depart`);
  return res.data.ride;
}

/** Complete the ride: IN_PROGRESS → COMPLETED. Returns driver's share in pesewas. */
export async function driverComplete(
  rideId: string,
): Promise<{ ride: Ride; driverSharePesewas: number }> {
  const res = await api.post<{ ride: Ride; driverSharePesewas: number }>(
    `/rides/${rideId}/complete`,
  );
  return res.data;
}

/** A single ride request the driver is eligible to claim. */
export interface EligibleRideItem {
  rideId: string;
  /** The requesting rider's first name (newer servers). */
  riderFirstName?: string;
  pickupZoneName: string;
  pickupZoneId: string;
  dropoffZoneName: string;
  dropoffZoneId: string;
  /** Where the rider asked to go, by name ("Night Market") — never coordinates before accepting. Absent from older servers. */
  pickupPlaceName?: string;
  dropoffPlaceName?: string;
  type: RideType;
  /** Riders on the request. Optional: servers before the driver redesign don't send it. */
  seats?: number;
  /** Base fare for the ride in pesewas (per-rider for SHARED, flat for LONE). */
  farePesewas: number;
  /** Driver's 85% share in pesewas. */
  driverSharePesewas: number;
  /** ISO timestamp when the ride was first requested (for "X min ago" display). */
  createdAt: string;
  /** True if this driver is the best-fit match for this ride (Phase-2e scoring). */
  bestFit: boolean;
  /**
   * Ride offers (servers from 2026-10; absent from older ones). Numbers and
   * names only — the server never sends a pickup's coordinates or the
   * rider's note before the driver accepts.
   */
  /** Average stars drivers gave this rider, or null if none yet. */
  riderRating?: number | null;
  /** From the driver to the pickup's named place, rounded. */
  pickupDistanceMeters?: number | null;
  pickupMinutes?: number | null;
  /** The trip itself, pickup to drop-off. */
  tripDistanceMeters?: number | null;
  tripMinutes?: number | null;
  /** When the request stops being offered at all (ISO). */
  expiresAt?: string;
  /** How long the offer's countdown runs, set by the server. */
  offerSeconds?: number;
  /**
   * Its pop-up already ran out on this driver (servers from 2026-11): it
   * stays in the list while the rider searches, but never pops up again.
   */
  offerTimedOut?: boolean;
}

/**
 * Fetch the list of REQUESTED rides this driver is currently eligible to
 * claim — the Home list and the offer pop-ups. Pass the driver's position
 * so each offer says how far the pickup is from them.
 */
export async function getEligibleRides(position?: { latitude: number; longitude: number } | null): Promise<EligibleRideItem[]> {
  const res = await api.get<{ rides: EligibleRideItem[] }>("/driver/rides/eligible", {
    params: position ? { lat: position.latitude.toFixed(5), lng: position.longitude.toFixed(5) } : undefined,
  });
  return readList<EligibleRideItem>(res.data, "rides");
}

// ─── The request board (2026-11-25) ─────────────────────────────────────────

/** A request on the board: an eligible request, plus whether this driver can take it now. */
export interface BoardRideItem extends EligibleRideItem {
  /** When the rider's search started (ISO): "waiting 3 min". */
  searchingSince: string;
  /** Takeable now: with no trip, any; on a Shared trip, one that fits the car. */
  boardCanTake: boolean;
  /** Why not, in words ("Your car is full"), or null. */
  boardNote: string | null;
  /** It fits the car this driver is driving: "On your way · +3 min" (newer servers). */
  onYourWay?: { extraMinutes: number; label: string } | null;
}

export interface RequestBoard {
  /** False while CampusRide is closed (service hours): nothing listed. */
  open: boolean;
  /** False when the server has this driver offline. */
  online: boolean;
  /** The driver's trip, if any. */
  car: { rideId: string; type: RideType; status: string; freeSeats: number } | null;
  rides: BoardRideItem[];
  /** Scheduled cars open to drivers ("Scheduled" on the board); [] from servers before scheduled rides. */
  scheduled: import("@rida/shared").DriverScheduledCarView[];
}

/** Every open request on campus, nearest first (GET /driver/requests/board). */
export async function getRequestBoard(position?: { latitude: number; longitude: number } | null): Promise<RequestBoard> {
  const res = await api.get<RequestBoard>("/driver/requests/board", {
    params: position ? { lat: position.latitude.toFixed(5), lng: position.longitude.toFixed(5) } : undefined,
  });
  return { open: res.data.open ?? true, online: res.data.online ?? true, car: res.data.car ?? null, rides: readList<BoardRideItem>(res.data, "rides"), scheduled: Array.isArray(res.data.scheduled) ? res.data.scheduled : [] };
}

// ─── Completed-ride history (read-only, derived earnings) ────────────────────

export interface DriverRideHistoryItem {
  rideId: string;
  pickupZoneName: string;
  dropoffZoneName: string;
  /** Where the trip actually went, by name. Absent from older servers. */
  pickupPlaceName?: string;
  dropoffPlaceName?: string;
  type: RideType;
  source: RideSource;
  /** ISO timestamp the ride was marked COMPLETED. */
  completedAt: string;
  /** The FARE riders paid for the trip, pesewas (all riders on a shared trip). */
  facePesewas: number;
  /**
   * The driver's 85% SHARE of that fare ("You earn"), pesewas — after
   * commission. Despite the (older) name, not a gross. Accrued, not paid out.
   */
  driverGrossPesewas: number;
}

/**
 * All time, by the ONE earnings rule (earningsTotals in @rida/shared):
 * gross = the fares, commission = 15% of them, net = the driver's shares.
 */
export interface DriverRideHistorySummary {
  totalRides: number;
  /** The fares riders paid, pesewas. (Servers before 2026-10-21 sent the sum of the driver's shares here.) */
  totalGrossPesewas: number;
  /** CampusRide's 15% of those fares, pesewas. 0 from servers before 2026-10-21. */
  totalCommissionPesewas: number;
  /**
   * Phase 4: total 15% platform commission recorded against this driver on
   * completed CASH rides (CommissionLedger). An unenforced debt record — no
   * settlement mechanism exists yet — so this is everything on file, not an
   * unpaid balance.
   */
  commissionOwedPesewas: number;
  /** What the driver keeps after commission: the sum of their 85% shares. */
  netPesewas: number;
  /** How many completed rides carry a commission row (CASH rides only). */
  commissionRidesCount: number;
}

export interface DriverRideHistory {
  rides: DriverRideHistoryItem[];
  summary: DriverRideHistorySummary;
}

const EMPTY_HISTORY_SUMMARY: DriverRideHistorySummary = {
  totalRides: 0,
  totalGrossPesewas: 0,
  totalCommissionPesewas: 0,
  commissionOwedPesewas: 0,
  netPesewas: 0,
  commissionRidesCount: 0,
};

/**
 * Fetch the authenticated driver's completed rides + derived earnings
 * summary (always all time). With `since`, only the rides completed since
 * then are listed (the server lists at most 8 days back).
 */
export async function getDriverRideHistory(options: { since?: Date } = {}): Promise<DriverRideHistory> {
  const res = await api.get<DriverRideHistory>("/driver/rides/history", {
    params: options.since ? { since: options.since.toISOString() } : undefined,
  });
  return {
    rides: readList<DriverRideHistoryItem>(res.data, "rides"),
    summary: { ...EMPTY_HISTORY_SUMMARY, ...res.data?.summary },
  };
}

// ─── Fill-your-car assembly (Phase 6b-2) ─────────────────────────────────────

/**
 * A passenger already in the driver's car — with their exact pins, labels
 * and note (this driver's own riders only), null for a ride booked without them.
 */
export interface PassengerInCar extends Partial<RidePinFields> {
  id: string;
  riderId: string;
  /** Phase 4: so the driver can identify and call this passenger at pickup. */
  riderName?: string | null;
  riderPhone?: string | null;
  pickupZoneName: string;
  dropoffZoneName: string;
  /** Zone ids, for placing the rider's stops on the map. Optional: older servers don't send them. */
  pickupZoneId?: string;
  dropoffZoneId?: string;
  /** The booking's fare in pesewas (all its seats), including a wait fee charged at pickup. */
  lockedFare: number | null;
  status: PassengerStatus;
  /**
   * Seats this booking takes (Shared 1–3) or people in it (Ride alone 1–4),
   * @rida/shared rides/seats.ts. Absent from older servers: 1.
   */
  seats?: number;
  /** ISO time the driver reached this rider's pickup (wait timer, "rider didn't show"). */
  arrivedAt?: string | null;
  /** The pickup wait while ARRIVED (@rida/shared rides/waitFee.ts); absent from older servers. */
  wait?: SeatWait | null;
  /** A wait fee charged at pickup (already in lockedFare). */
  waitFeePesewas?: number | null;
  /** ISO time "Rider didn't show" opens; null: not yet (no wait timer). Absent from older servers. */
  noShowOpensAt?: string | null;
}

/**
 * A pending SHARED request the driver can add to their car. ALL pending
 * addable requests are returned (not just compatible ones) — `compatible`
 * is a sort-order/badge hint only, never a filter; the driver may add any of
 * them. No fare-impact preview — shared fare is flat per rider.
 */
export interface FillSuggestion {
  requestRideId: string;
  /** The requesting rider's first name (newer servers). */
  riderFirstName?: string;
  pickupZoneName: string;
  pickupZoneId: string;
  dropoffZoneName: string;
  dropoffZoneId: string;
  /** By name only (not this driver's rider yet). Absent from older servers. */
  pickupPlaceName?: string;
  dropoffPlaceName?: string;
  createdAt: string;
  /** True for requests ranked compatible by the existing Phase-2c scoring — badge-eligible, sorted first. */
  compatible: boolean;
  /**
   * The fare this rider was quoted on their request, and pays if added
   * (a request made before a price change keeps its price). Absent from
   * older servers: today's shared fare then.
   */
  farePesewas?: number;
  /** Seats this request needs (servers from 2026-11; 1 from every app). */
  seats?: number;
  /** Fill moving cars first: offered to this driver only until `until` (ISO), adding about `extraMinutes`. */
  movingOffer?: { until: string; extraMinutes: number } | null;
}

export interface FillSuggestionsResult {
  occupancy: number;
  /** Seats left now: capacity less riders on board and waiting (servers from 2026-11). */
  freeSeats?: number;
  passengers: PassengerInCar[];
  suggestions: FillSuggestion[];
}

export interface AddPassengerResult {
  occupancy: number;
  passengers: PassengerInCar[];
}

/**
 * Returns ranked compatible SHARED requests that can be added to the anchor
 * ride, plus a fare-impact preview for each. Read-only — no DB writes.
 */
export async function getFillSuggestions(rideId: string): Promise<FillSuggestionsResult> {
  const res = await api.get<FillSuggestionsResult>(`/rides/${rideId}/fill-suggestions`);
  return {
    ...res.data,
    passengers: readList<PassengerInCar>(res.data, "passengers"),
    suggestions: readList<FillSuggestion>(res.data, "suggestions"),
  };
}

/**
 * Adds a compatible SHARED request to the driver's claimed car.
 * Returns the updated passenger list with current locked fares.
 */
export async function addPassenger(
  rideId: string,
  requestRideId: string,
  options?: {
    timeoutMs?: number;
    /** The driver's position, for the server's detour check on a moving car. */
    position?: { latitude: number; longitude: number } | null;
    source?: AcceptSource;
  },
): Promise<AddPassengerResult> {
  const res = await api.post<AddPassengerResult>(
    `/rides/${rideId}/add-passenger`,
    {
      requestRideId,
      ...(options?.source ? { source: options.source } : {}),
      ...(options?.position ? { lat: options.position.latitude, lng: options.position.longitude } : {}),
    },
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return { ...res.data, passengers: readList<PassengerInCar>(res.data, "passengers") };
}

// ─── Per-passenger lifecycle (Phase 6b-3) ────────────────────────────────────

export interface RidePassengerRecord {
  id: string;
  rideId: string;
  riderId: string;
  pickupZoneId: string;
  dropoffZoneId: string;
  fareCharged: number | null;
  lockedFare: number | null;
  status: PassengerStatus;
}

export interface PassengerLifecycleResult {
  passenger: RidePassengerRecord;
  /** The anchor ride, including ALL passengers — its status may have changed
   * as a side effect (first pickup -> IN_PROGRESS, last dropoff -> COMPLETED). */
  ride: Ride & { passengers: RidePassengerRecord[] };
  /** "arrived": whether the rider's wait timer started, or why not (absent from older servers). */
  waitTimer?: "STARTED" | "TOO_FAR" | "NO_POSITION";
  /** With a waitTimer that didn't start: "Get closer to the pickup to start the wait timer." */
  waitTimerMessage?: string;
}

/**
 * Driver has arrived at this one passenger's pickup point. WAITING -> ARRIVED.
 * `position`: where the phone is now — the server starts the rider's wait
 * timer only within 100 m of their pickup. Again on an ARRIVED seat whose
 * timer didn't start: tries to start it.
 */
export async function passengerArrived(
  rideId: string,
  passengerId: string,
  options?: { timeoutMs?: number; position?: { latitude: number; longitude: number } | null },
): Promise<PassengerLifecycleResult> {
  const res = await api.post<PassengerLifecycleResult>(
    `/rides/${rideId}/passengers/${passengerId}/arrived`,
    options?.position ? { lat: options.position.latitude, lng: options.position.longitude } : undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data;
}

/**
 * Driver has picked up this one passenger. ARRIVED -> PICKED_UP. If this is
 * the ride's first pickup, the ride itself walks to IN_PROGRESS as a side
 * effect — check the returned `ride.status` to detect that.
 */
export async function passengerPickup(
  rideId: string,
  passengerId: string,
  options?: { timeoutMs?: number },
): Promise<PassengerLifecycleResult> {
  const res = await api.post<PassengerLifecycleResult>(
    `/rides/${rideId}/passengers/${passengerId}/pickup`,
    undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data;
}

/**
 * Driver has dropped off this one passenger. PICKED_UP -> DROPPED_OFF. If no
 * passenger remains active, the ride itself completes as a side effect —
 * check the returned `ride.status` to detect that.
 */
export async function passengerDropoff(
  rideId: string,
  passengerId: string,
  options?: { timeoutMs?: number },
): Promise<PassengerLifecycleResult> {
  const res = await api.post<PassengerLifecycleResult>(
    `/rides/${rideId}/passengers/${passengerId}/dropoff`,
    undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data;
}

/** A precomputed road route between two zones (GET /zones/routes). */
export interface ZoneRoute {
  fromZoneId: string;
  toZoneId: string;
  /** Google encoded polyline; decode with decodePolyline from @rida/shared. */
  polyline: string;
  distanceMeters: number;
  durationSeconds: number;
  /** "campus" (or "osrm" | "ors" from before 2026-10-29) — decides the attribution the map shows. */
  provider?: string;
}

/** Every stored zone-to-zone road route. Empty until the precompute script has run. */
export async function getZoneRoutes(): Promise<ZoneRoute[]> {
  const res = await api.get<{ routes: ZoneRoute[] }>("/zones/routes");
  return readList<ZoneRoute>(res.data, "routes");
}

/**
 * Undo a pickup or drop-off just made ("Undo" on the trip screen). The
 * server takes it only shortly after the step and only if nothing later
 * happened to that seat; never for the trip's last drop-off. `withArrival`:
 * the pickup was marked straight from WAITING, so the arrival sent with it
 * goes too.
 */
export async function passengerUndo(
  rideId: string,
  passengerId: string,
  step: UndoableStep,
  options?: { timeoutMs?: number; withArrival?: boolean },
): Promise<PassengerLifecycleResult> {
  const res = await api.post<PassengerLifecycleResult>(
    `/rides/${rideId}/passengers/${passengerId}/undo`,
    { step, ...(options?.withArrival ? { withArrival: true } : {}) },
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data;
}

/**
 * Cancel a rider's pickup before they're picked up.
 *
 * - With a DriverCancelReason (and an optional note): "Cancel pickup", from
 *   WAITING or ARRIVED. The rider's request goes back to searching for
 *   another driver; it counts as this driver's cancellation.
 * - With "NO_SHOW": "Rider didn't show" (3 minutes after arriving).
 * - With neither (builds from before the reasons): WAITING only.
 */
export async function passengerCancel(
  rideId: string,
  passengerId: string,
  options?: {
    timeoutMs?: number;
    reason?: "NO_SHOW" | DriverCancelReason;
    note?: string | null;
  },
): Promise<PassengerLifecycleResult> {
  const note = options?.note?.trim();
  const res = await api.post<PassengerLifecycleResult>(
    `/rides/${rideId}/passengers/${passengerId}/cancel`,
    options?.reason ? { reason: options.reason, ...(note && options.reason !== "NO_SHOW" ? { note } : {}) } : undefined,
    options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : undefined,
  );
  return res.data;
}

// ─── Add-rider route preview ──────────────────────────────────────────────────

export interface AddRiderPreviewStop {
  key: string;
  kind: "PICKUP" | "DROPOFF";
  /** True for the new rider's pickup and drop-off. */
  isNew: boolean;
  riderFirstName: string;
  zoneId: string;
  zoneName: string;
  /** The stop's name ("Night Market"); absent from older servers. */
  label?: string;
  /** The car's riders at their exact pins; the new rider at the named place their pin is at or near. */
  latitude: number;
  longitude: number;
}

export interface AddRiderPreviewResult {
  requestRideId: string;
  riderFirstName?: string;
  pickupZoneName: string;
  dropoffZoneName: string;
  pickupPlaceName?: string;
  dropoffPlaceName?: string;
  farePesewas: number;
  driverSharePesewas: number;
  addedSeconds: number;
  addedMinutes: number;
  /** How much later the most-delayed rider already in the car is dropped off (0 with nobody on board). */
  maxOnboardDelayMinutes: number;
  /** When the request stops being offered (ISO). */
  expiresAt: string;
  /** How long the trip screen's pop-up counts down, set by the server (newer servers; 15 s otherwise). */
  offerSeconds?: number;
  pickupIndex: number;
  dropoffIndex: number;
  /** Every remaining stop with the new rider slotted in, in order. */
  stops: AddRiderPreviewStop[];
  /** Encoded polylines (decodePolyline from @rida/shared). */
  currentPolyline: string;
  proposedPolyline: string;
}

/**
 * Where a waiting rider would slot into this car, the new route, the time it
 * adds and the extra fare. Read-only. Answers 409 (code REQUEST_UNAVAILABLE,
 * CAR_FULL or CAR_CLOSED) when the rider couldn't be added right now.
 */
export async function getAddRiderPreview(
  rideId: string,
  requestRideId: string,
  position: { latitude: number; longitude: number } | null,
): Promise<AddRiderPreviewResult> {
  const res = await api.get<AddRiderPreviewResult>(`/rides/${rideId}/add-preview`, {
    params: {
      requestRideId,
      ...(position ? { lat: position.latitude.toFixed(6), lng: position.longitude.toFixed(6) } : {}),
    },
  });
  return { ...res.data, stops: readList<AddRiderPreviewStop>(res.data, "stops") };
}

// ─── Commission balance (GET /driver/balance) and paying it ────────────────

/** One row of the driver's balance history: + adds to what they owe, − takes it off. */
export interface DriverBalanceEntry {
  id: string;
  kind: BalanceEntryKind;
  effectPesewas: number;
  at: string;
  rideId: string | null;
  /** "Night Market → Pent Hostel", for a trip's commission. */
  route: string | null;
  /** How a payment was made: "CASH", "MOMO", "OTHER" (in person) or "PAYSTACK" (in the app). */
  method: string | null;
  reference: string | null;
  momoNetwork: string | null;
  phoneLast4: string | null;
  grossPesewas: number | null;
  feePesewas: number | null;
  isReversal: boolean;
}

/** A payment through Paystack, as the server sees it now. */
export interface CommissionPayment {
  reference: string;
  status: CommissionPaymentStatus;
  channel: "MOMO" | "CHECKOUT";
  owedPesewas: number;
  feePesewas: number;
  grossPesewas: number;
  momoNetwork: MomoNetwork | null;
  phoneLast4: string | null;
  /** The network asked for a code: send it with submitCommissionOtp. */
  needsOtp: boolean;
  /** What to tell the driver: approve on the phone, enter the code, or why it failed. */
  message: string | null;
  /** Paystack's page to open in the browser, while it can still be paid. */
  checkoutUrl: string | null;
  createdAt: string;
  confirmedAt: string | null;
}

export interface DriverBalance {
  /** What the driver owes now (commissions − payments − waivers). Below 0: paid ahead. */
  balancePesewas: number;
  commissionPesewas: number;
  paidPesewas: number;
  waivedPesewas: number;
  rules: {
    debtLimitPesewas: number;
    warningPercent: number;
    warningPesewas: number;
    enforcementEnabled: boolean;
    feeBps: number;
    feeCapPesewas: number | null;
  };
  /** Going online is refused until they pay. */
  blocked: boolean;
  /** "You owe GH₵85. Pay before GH₵100 to keep driving.", or null. */
  warning: string | null;
  /** False until the server has a Paystack key. */
  canPay: boolean;
  minPaymentPesewas: number;
  /** What paying now would cost (null when too little is owed). */
  quote: PaystackQuote | null;
  pendingPayment: CommissionPayment | null;
  /** The latest payment or waiver that still stands ("Last paid GH₵40.20 · 9 Nov"); null from servers before 2026-11-09's redesign. */
  lastCredit: LastCredit | null;
  /** Every entry, newest first. The Balance screen no longer lists it. */
  history: DriverBalanceEntry[];
  /** The launch bonus credited so far, and what CampusRide paid out (2026-12-03; absent from an older server). */
  bonusPesewas?: number;
  paidOutPesewas?: number;
  /** What CampusRide owes the driver now (their bonus beyond their commission); 0 when nothing. */
  owedToDriverPesewas?: number;
}

export async function getDriverBalance(): Promise<DriverBalance> {
  const res = await api.get<DriverBalance>("/driver/balance");
  return { ...res.data, lastCredit: res.data?.lastCredit ?? null };
}

/**
 * Today's December launch bonus (GET /driver/bonus, 2026-12-03): riders
 * carried, the bonus so far, the tiers and the last day. An older server
 * (404) has no bonus: `active: false`, and the card stays hidden.
 */
export async function getDriverBonus(): Promise<DriverBonusToday> {
  try {
    const res = await api.get<DriverBonusToday>("/driver/bonus");
    return res.data;
  } catch (err) {
    if (errorStatus(err) === 404) {
      return { active: false, day: "", riders: 0, countedRiders: 0, bonusPesewas: 0, faresPesewas: 0, tiers: [], startsOn: null, endsOn: "", minTripMeters: 0, maxPerRiderPerDay: 0 };
    }
    throw err;
  }
}

/** Starts paying the whole balance: MoMo (the driver approves on their phone) or Paystack's checkout page. */
export async function startCommissionPayment(
  input: { channel: "MOMO"; phone: string; network: MomoNetwork } | { channel: "CHECKOUT" },
): Promise<CommissionPayment> {
  const res = await api.post<{ payment: CommissionPayment }>("/driver/balance/payments", input, { timeout: 45_000 });
  return res.data.payment;
}

/** The payment as it stands; the server asks Paystack while it's unfinished. */
export async function getCommissionPayment(reference: string): Promise<CommissionPayment> {
  const res = await api.get<{ payment: CommissionPayment }>(`/driver/balance/payments/${encodeURIComponent(reference)}`);
  return res.data.payment;
}

/** The code a network asked for (Telecel's voucher, an OTP). */
export async function submitCommissionOtp(reference: string, otp: string): Promise<CommissionPayment> {
  const res = await api.post<{ payment: CommissionPayment }>(
    `/driver/balance/payments/${encodeURIComponent(reference)}/otp`,
    { otp },
    { timeout: 45_000 },
  );
  return res.data.payment;
}

// ─── Fill moving cars first: auto-add (services/ride/movingFirst.ts) ────────

export interface DriverSettings {
  /** "Auto-add riders on my way". */
  autoAddRiders: boolean;
  autoAddDefault: boolean;
  movingFirstEnabled: boolean;
}

export const driverSettingsQueryKey = ["driverSettings"] as const;

export async function getDriverSettings(): Promise<DriverSettings> {
  const res = await api.get<DriverSettings>("/driver/settings");
  return res.data;
}

export async function saveDriverSettings(autoAddRiders: boolean): Promise<DriverSettings> {
  const res = await api.patch<DriverSettings>("/driver/settings", { autoAddRiders });
  return res.data;
}

/** Undo an auto-added rider (within 15 s, before pickup). */
export async function undoAutoAdd(carId: string, passengerId: string): Promise<void> {
  await api.post(`/rides/${carId}/passengers/${passengerId}/undo-add`, {});
}

// ─── Next trip (@rida/shared rides/nextTrip.ts) ─────────────────────────────

/** The next-trip offer open to this driver, and their queued next trip. A server too old to say: neither. */
export async function getNextTrip(): Promise<NextTripState> {
  try {
    const res = await api.get<Partial<NextTripState>>("/driver/next-trip");
    return { offer: res.data?.offer ?? null, queued: res.data?.queued ?? null };
  } catch (err) {
    if (errorStatus(err) === 404) return { offer: null, queued: null };
    throw err;
  }
}

/** Accept a next-trip offer. `startedRideId`: the current trip had already ended, so this is the trip now. */
export async function acceptNextTrip(rideId: string): Promise<{ queued: QueuedNextTrip | null; startedRideId: string | null }> {
  const res = await api.post<{ queued: QueuedNextTrip | null; startedRideId: string | null }>(`/rides/${rideId}/next-trip/accept`, {});
  return { queued: res.data.queued ?? null, startedRideId: res.data.startedRideId ?? null };
}

/** Give the queued next trip back: the rider's request searches again. */
export async function giveBackNextTrip(rideId: string): Promise<void> {
  await api.post(`/rides/${rideId}/next-trip/give-back`, {});
}
