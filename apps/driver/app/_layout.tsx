import { useCallback } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, usePathname, useRouter, type ErrorBoundaryProps } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { DRIVER_DEEP_LINK_POLICY, holdUpdateScreen } from "@rida/shared";
import {
  AppErrorScreen,
  AppUpdateGate,
  LaunchUpdateGate,
  getDriverActiveRide,
  AuthProvider,
  TermsConfirmationGate,
  hideSplashScreen,
  holdSplashScreen,
  initMonitoring,
  installAppStateFocusManager,
  useAppFonts,
  useClearQueryCacheOnAccountChange,
  useDeepLinkGuard,
  withMonitoring,
} from "@rida/mobile-shared";
import { DriverPresenceProvider, useDriverPresence } from "../lib/presence";
import { DriverLocationProvider } from "../lib/location";
import { LocationDisclosureProvider } from "../components/LocationDisclosure";
// The background location task is defined by the app's entry (index.ts),
// before this layout loads; imported here too, harmlessly, for the provider.
import "../lib/backgroundLocation";
import { TripRuntime } from "../lib/tripRuntime";
import { RiderAddedListener } from "../lib/riderAdded";
import { RequestsSync } from "../lib/requestsSync";
import { NextTripHost } from "../lib/nextTrip";
import { DriverPushNotifications } from "../lib/push";
import { useDriverTripState } from "../lib/activeTrip";

// Error and crash reporting (Sentry), when a DSN was built in: before
// anything renders, so a crash on the first screen is reported too.
initMonitoring("driver");

// The splash stays up until Figtree has loaded and the first screen is laid
// out under it: the root view's onLayout below hides it.
holdSplashScreen();

const queryClient = new QueryClient();

// Coming back from the background refetches active queries — including the
// driver's current trip, so the active-trip banner is never stale.
installAppStateFocusManager();

/** Drops the previous driver's cached trip data on log out / account change. */
function SessionCacheReset() {
  useClearQueryCacheOnAccountChange();
  return null;
}

/**
 * Drops inbound deep links that aren't on the driver allowlist. The app
 * registers the campusride-driver:// scheme, so any other app or web page can
 * launch it with a URL of its choosing; anything unrecognised sends us back
 * to the start screen instead of opening an arbitrary route. The one
 * parameterised route (ride/:id) accepts an id-shaped segment only.
 */
function DeepLinkGuard() {
  const router = useRouter();
  const onBlocked = useCallback(() => router.replace("/"), [router]);
  useDeepLinkGuard(DRIVER_DEEP_LINK_POLICY, onBlocked);
  return null;
}

/**
 * "Time to update" when this store version is below the server's minimum
 * (docs/runbooks/releasing.md). Never mid-trip, nor over the trip screen's
 * summary (the fare to collect): it shows once the driver has left it. When
 * it comes up, the driver goes offline, so no offers arrive that they can't
 * answer.
 */
function DriverUpdateGate() {
  const trip = useDriverTripState();
  const onTripScreen = usePathname().startsWith("/ride/");
  const { isOnline, toggle } = useDriverPresence();
  const goOffline = useCallback(() => {
    if (isOnline) toggle();
  }, [isOnline, toggle]);
  return <AppUpdateGate app="driver" hold={holdUpdateScreen({ trip, onTripScreen })} onShow={goOffline} />;
}

/** A newer bundle on a fresh launch: never mid-trip (then from the next launch). Signed out: no trip. */
const driverTripActive = () =>
  getDriverActiveRide().then(
    (ride) => ride !== null,
    (err: { response?: { status?: number } }) => err?.response?.status !== 401,
  );

function RootLayout() {
  const fontsReady = useAppFonts();
  if (!fontsReady) return null;

  return (
    // Required for react-native-gesture-handler gestures (the trip screen's
    // slide-to-confirm) to work at all.
    <GestureHandlerRootView style={{ flex: 1 }} onLayout={hideSplashScreen}>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <DriverLocationProvider>
            <LocationDisclosureProvider>
              <DriverPresenceProvider>
                <DeepLinkGuard />
                <SessionCacheReset />
                <DriverPushNotifications />
                {/* Live location + automatic arrival on every screen during a trip. */}
                <TripRuntime />
                {/* Auto-added riders (fill moving cars first): the banner's data and its sound. */}
                <RiderAddedListener />
                {/* Requests lists follow seat changes, closed requests and reconnects live. */}
                <RequestsSync />
                <Stack screenOptions={{ headerShown: false }} />
                {/* Next trip offers while on a trip (no driver free), over every screen. */}
                <NextTripHost />
                {/* An account from before sign-up asked 18+ and the terms: asked once, over every screen. */}
                <TermsConfirmationGate />
                {/* Last, so it covers everything else, the terms confirmation included. */}
                <DriverUpdateGate />
                <LaunchUpdateGate app="driver" isRideActive={driverTripActive} />
              </DriverPresenceProvider>
            </LocationDisclosureProvider>
          </DriverLocationProvider>
        </AuthProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

/** A screen that throws shows "Something went wrong" with a retry instead of going blank. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <AppErrorScreen {...props} where="driver-root" />;
}

export default withMonitoring(RootLayout);
