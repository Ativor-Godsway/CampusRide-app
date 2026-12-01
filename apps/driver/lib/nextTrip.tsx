import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "expo-router";
import {
  DRIVER_EVENTS,
  NEXT_TRIP_OFFER_TITLE,
  offerKindLabel,
  spokenCedis,
  type NextTripChangedPayload,
  type NextTripOffer,
  type NextTripState,
  type OfferClosedPayload,
} from "@rida/shared";
import {
  StatusChip,
  acceptNextTrip,
  errorStatus,
  getNextTrip,
  getRideSocket,
  serverNow,
  serverReason,
  useAuth,
} from "@rida/mobile-shared";
import { RequestTakeover } from "../components/offers/RequestTakeover";
import { driverActiveRideQueryKey, markTripOpened } from "./activeTrip";
import { alertNewOffer } from "./offerAlert";
import { runRejectOffer } from "./tripActions";
import { useZones } from "./zones";

/**
 * Next trip (@rida/shared rides/nextTrip.ts): when no driver is free, a
 * request can be offered to this driver while they are on a trip, as their
 * NEXT trip. Accepted, it waits until the current trip ends, then the server
 * makes it this driver's trip and the app goes straight to its pickup (the
 * trip screen's "Go to next pickup", or Home opening the new trip).
 *
 * The server is the source of truth (GET /driver/next-trip): the offer open
 * now and the queued next trip. `driver:next_trip_offer` and
 * `driver:next_trip_changed` make it refetch at once; so do the socket
 * reconnecting and the app coming to the front.
 */

export const nextTripQueryKey = ["nextTrip"] as const;

const EMPTY: NextTripState = { offer: null, queued: null };

/** The offer open to this driver and their queued next trip. */
export function useNextTrip(): NextTripState {
  const { isAuthenticated, user } = useAuth();
  const { data } = useQuery({
    queryKey: nextTripQueryKey,
    queryFn: getNextTrip,
    enabled: isAuthenticated && user?.role === "DRIVER" && Boolean(user?.driver?.isApproved),
    // The queued card's "about N min" moves with the trip.
    refetchInterval: (q) => (q.state.data?.queued || q.state.data?.offer ? 15_000 : 60_000),
  });
  return data ?? EMPTY;
}

// ─── What changed last (for the trip screen's notices and "Go to next pickup") ─

interface Changes {
  /** The last change the server announced, numbered so the same one is seen once. */
  last: (NextTripChangedPayload & { seq: number }) | null;
  /** The next trip that became this driver's trip (it started), if any this session. */
  startedRideId: string | null;
}

let changes: Changes = { last: null, startedRideId: null };
let seq = 0;
const listeners = new Set<() => void>();

function note(payload: NextTripChangedPayload): void {
  seq += 1;
  changes = {
    last: { ...payload, seq },
    startedRideId: payload.change === "STARTED" ? payload.rideId : changes.startedRideId,
  };
  for (const l of listeners) l();
}

/** The trip screen: the next trip that started, and the last change (rider cancelled, back to search). */
export function useNextTripChanges(): Changes {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => changes,
  );
}

/** A next trip started from an accept (the current trip had already ended). */
export function noteNextTripStarted(rideId: string): void {
  note({ rideId, change: "STARTED" });
}

// ─── The offer, over everything ─────────────────────────────────────────────

/**
 * Mounted once in the root layout: keeps the next trip in step with the
 * server and shows an offer full screen, on any screen, with its countdown.
 * Renders nothing otherwise.
 */
export function NextTripHost() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { isAuthenticated, user } = useAuth();
  const isDriver = isAuthenticated && user?.role === "DRIVER";
  const state = useNextTrip();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  useEffect(() => {
    if (!isDriver) return;
    const socket = getRideSocket();
    const refetch = () => void queryClient.invalidateQueries({ queryKey: nextTripQueryKey });
    const onOffer = (offer: NextTripOffer) => {
      if (!offer || typeof offer.rideId !== "string") return;
      queryClient.setQueryData<NextTripState>(nextTripQueryKey, (old) => ({ offer, queued: old?.queued ?? null }));
      alertNewOffer();
    };
    const onChanged = (payload: NextTripChangedPayload) => {
      if (!payload || typeof payload.rideId !== "string") return;
      // Started: it is this driver's trip now. The trip screen they're on moves
      // to it (after the summary, or at once if that trip was cancelled); from
      // anywhere else it opens now. Home doesn't open it a second time.
      if (payload.change === "STARTED") {
        markTripOpened(payload.rideId);
        void queryClient.invalidateQueries({ queryKey: driverActiveRideQueryKey });
        if (!pathRef.current.startsWith("/ride/")) router.push(`/ride/${payload.rideId}`);
      }
      note(payload);
      refetch();
    };
    const onClosed = (payload: OfferClosedPayload) => {
      const now = queryClient.getQueryData<NextTripState>(nextTripQueryKey);
      if (now?.offer?.rideId === payload?.rideId) refetch();
    };
    socket.on(DRIVER_EVENTS.NEXT_TRIP_OFFER, onOffer);
    socket.on(DRIVER_EVENTS.NEXT_TRIP_CHANGED, onChanged);
    socket.on(DRIVER_EVENTS.OFFER_CLOSED, onClosed);
    socket.on("connect", refetch);
    const sub = AppState.addEventListener("change", (s) => s === "active" && refetch());
    return () => {
      socket.off(DRIVER_EVENTS.NEXT_TRIP_OFFER, onOffer);
      socket.off(DRIVER_EVENTS.NEXT_TRIP_CHANGED, onChanged);
      socket.off(DRIVER_EVENTS.OFFER_CLOSED, onClosed);
      socket.off("connect", refetch);
      sub.remove();
    };
  }, [isDriver, queryClient, router]);

  const offer = state.offer;
  // Answered on this phone (accepted, declined, or run out): not shown again.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set());
  const shown = offer && !answered.has(offer.rideId) ? offer : null;

  const answer = useCallback((rideId: string) => setAnswered((s) => new Set(s).add(rideId)), []);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setAccepting(false);
    setError(null);
  }, [shown?.rideId]);

  const onAccept = useCallback(() => {
    if (!shown || accepting) return;
    setAccepting(true);
    setError(null);
    acceptNextTrip(shown.rideId).then(
      (result) => {
        answer(shown.rideId);
        setAccepting(false);
        queryClient.setQueryData<NextTripState>(nextTripQueryKey, { offer: null, queued: result.queued });
        void queryClient.invalidateQueries({ queryKey: nextTripQueryKey });
        if (result.startedRideId) {
          markTripOpened(result.startedRideId);
          noteNextTripStarted(result.startedRideId);
          void queryClient.invalidateQueries({ queryKey: driverActiveRideQueryKey });
          router.push(`/ride/${result.startedRideId}`);
        }
      },
      (err) => {
        setAccepting(false);
        // Refused (taken, cancelled, closed): say why, then it closes by itself.
        const status = errorStatus(err);
        if (status === 409 || status === 404) {
          setError(serverReason(err) ?? "This offer has closed.");
          setTimeout(() => {
            answer(shown.rideId);
            void queryClient.invalidateQueries({ queryKey: nextTripQueryKey });
          }, 2_500);
          return;
        }
        setError("No answer from CampusRide. Check your connection and try again.");
      },
    );
  }, [shown, accepting, answer, queryClient, router]);

  const onDecline = useCallback(() => {
    if (!shown) return;
    answer(shown.rideId);
    runRejectOffer(shown.rideId, "DECLINED");
  }, [shown, answer]);

  // Ran out with no answer: closed, and the server offers it to the next driver.
  const deadline = shown ? localDeadline(shown.expiresAt) : 0;
  const timedOut = useRef<string | null>(null);
  useEffect(() => {
    if (!shown || accepting) return;
    const left = deadline - Date.now();
    const close = () => {
      if (timedOut.current === shown.rideId) return;
      timedOut.current = shown.rideId;
      answer(shown.rideId);
      runRejectOffer(shown.rideId, "TIMED_OUT");
    };
    if (left <= 0) {
      close();
      return;
    }
    const t = setTimeout(close, left);
    return () => clearTimeout(t);
  }, [shown, deadline, accepting, answer]);

  if (!isDriver || !shown) return null;
  return (
    <NextTripTakeover offer={shown} deadline={deadline} accepting={accepting} error={error} onAccept={onAccept} onDecline={onDecline} />
  );
}

/** The server's expiry (its clock) on this phone's clock. */
function localDeadline(expiresAt: number): number {
  return expiresAt - (serverNow() - Date.now());
}

function NextTripTakeover({
  offer,
  deadline,
  accepting,
  error,
  onAccept,
  onDecline,
}: {
  offer: NextTripOffer;
  deadline: number;
  accepting: boolean;
  error: string | null;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { data: zones = [] } = useZones();
  const [shownAt] = useState(() => Date.now());
  const ends = useMemo(() => {
    const p = zones.find((z) => z.id === offer.pickupZoneId);
    const d = zones.find((z) => z.id === offer.dropoffZoneId);
    return p && d
      ? {
          pickup: { latitude: p.latitude, longitude: p.longitude, label: offer.pickupName },
          dropoff: { latitude: d.latitude, longitude: d.longitude, label: offer.dropoffName },
        }
      : null;
  }, [zones, offer]);
  const minutes = Math.max(1, Math.round(offer.minutesToPickup));

  return (
    <RequestTakeover
      accessibilityLabel={`${NEXT_TRIP_OFFER_TITLE}. ${offerKindLabel(offer.type, offer.seats)}, ${spokenCedis(offer.farePesewas)}. From ${offer.pickupName} to ${offer.dropoffName}. About ${minutes} minutes to the pickup.`}
      car={null}
      pickup={ends?.pickup ?? null}
      dropoff={ends?.dropoff ?? null}
      countdown={{ deadline, totalMs: Math.max(1, deadline - shownAt), frozenAt: accepting ? Date.now() : undefined }}
      eyebrow={NEXT_TRIP_OFFER_TITLE}
      chips={
        <>
          <StatusChip tone="amber" icon="time-outline" label="Next trip" />
          <StatusChip
            tone="neutral"
            icon={offer.type === "SHARED" ? "people-outline" : "person-outline"}
            label={offerKindLabel(offer.type, offer.seats)}
          />
        </>
      }
      farePesewas={offer.farePesewas}
      earnPesewas={offer.driverSharePesewas}
      from={offer.pickupName}
      to={offer.dropoffName}
      pickupLine={`Pickup · about ${minutes} min, after this trip`}
      dropoffLine="Drop-off"
      footnote="It starts when you finish your current trip. No new riders join this car meanwhile."
      accepting={accepting}
      error={error}
      acceptLabel="Accept next trip"
      onAccept={onAccept}
      onDecline={onDecline}
    />
  );
}
