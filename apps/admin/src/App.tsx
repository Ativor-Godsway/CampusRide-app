import { lazy, Suspense, useCallback, useEffect } from "react";
import { useAuth } from "./auth";
import { LoginScreen } from "./screens/LoginScreen";
import { Loading } from "./components/States";
import { ToastProvider } from "./components/Toast";
import { RouterProvider, useRouter, withParams } from "./lib/router";
import { MorePage, Shell } from "./shell/Shell";
import { OverviewPage } from "./pages/Overview";
import { RideDetail } from "./pages/RideDetail";
import { DriverDetail } from "./pages/DriverDetail";
import { RiderDetail } from "./pages/RiderDetail";
import { InvestorViewProvider, useInvestorView } from "./lib/useInvestorView";
import { MOVED, allowedPath, homeFor } from "./shell/nav";
import { recordPageView, setAnalyticsBase } from "./api";
import { useSiteRole } from "./lib/role";
import { NewVersionNote } from "./lib/newVersion";

// Pages other than the Overview load when first opened, so the first
// screen arrives quickly on a phone.
const LiveMapPage = lazy(() => import("./pages/LiveMap").then((m) => ({ default: m.LiveMapPage })));
const RidesPage = lazy(() => import("./pages/Rides").then((m) => ({ default: m.RidesPage })));
const SupplyPage = lazy(() => import("./pages/SupplyDemand").then((m) => ({ default: m.SupplyDemandPage })));
const CancellationsPage = lazy(() => import("./pages/Cancellations").then((m) => ({ default: m.CancellationsPage })));
const DriversPage = lazy(() => import("./pages/Drivers").then((m) => ({ default: m.DriversPage })));
const MoneyPage = lazy(() => import("./pages/Money").then((m) => ({ default: m.MoneyPage })));
const PricingPage = lazy(() => import("./pages/Pricing").then((m) => ({ default: m.PricingPage })));
const AuditPage = lazy(() => import("./pages/Audit").then((m) => ({ default: m.AuditPage })));
const RidersPage = lazy(() => import("./pages/Riders").then((m) => ({ default: m.RidersPage })));
const PlacesPage = lazy(() => import("./pages/Places").then((m) => ({ default: m.PlacesPage })));
const ScheduledPage = lazy(() => import("./pages/Scheduled").then((m) => ({ default: m.ScheduledPage })));
const SafetyPage = lazy(() => import("./pages/Safety").then((m) => ({ default: m.SafetyPage })));
const NotificationsPage = lazy(() => import("./pages/Notifications").then((m) => ({ default: m.NotificationsPage })));
const RequestsFeedPage = lazy(() => import("./pages/RequestsFeed").then((m) => ({ default: m.RequestsFeedPage })));
const FinancePage = lazy(() => import("./pages/Finance").then((m) => ({ default: m.FinancePage })));
const ActivityPage = lazy(() => import("./pages/Activity").then((m) => ({ default: m.ActivityPage })));
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));

/** An old address that moved (/cash → /money), keeping its query. */
function Moved({ to }: { to: string }) {
  const { search, navigate } = useRouter();
  useEffect(() => {
    const params = new URLSearchParams(search);
    // The old Finances page is the Commission tab now.
    if (to === "/money" && !params.has("tab")) params.set("tab", "commission");
    const q = params.toString();
    navigate(`${to}${q ? `?${q}` : ""}`, { replace: true });
  }, [to, search, navigate]);
  return null;
}

/** Sends someone to a page their role may open. */
function Redirect({ to }: { to: string }) {
  const { navigate } = useRouter();
  useEffect(() => navigate(to, { replace: true }), [to, navigate]);
  return null;
}

function Routes() {
  const { path } = useRouter();
  const role = useSiteRole();
  if (MOVED[path] && role === "ADMIN") return <Moved to={MOVED[path]} />;
  // Each role lands only on its own pages (the server refuses the rest anyway).
  if (!allowedPath(role, path)) return <Redirect to={homeFor(role)} />;
  switch (path) {
    case "/requests":
      return <RequestsFeedPage />;
    case "/finance":
      return <FinancePage />;
    case "/activity":
      return <ActivityPage />;
    case "/":
      return <OverviewPage />;
    case "/live":
      return <LiveMapPage />;
    case "/rides":
      return <RidesPage />;
    case "/scheduled":
      return <ScheduledPage />;
    case "/supply":
      return <SupplyPage />;
    case "/cancellations":
      return <CancellationsPage />;
    case "/drivers":
      return <DriversPage />;
    case "/money":
      return <MoneyPage />;
    case "/pricing":
      return <PricingPage />;
    case "/audit":
      return <AuditPage />;
    case "/riders":
      return <RidersPage />;
    case "/places":
      return <PlacesPage />;
    case "/safety":
      return <SafetyPage />;
    case "/notifications":
      return <NotificationsPage />;
    case "/settings":
      return <SettingsPage />;
    case "/more":
      return <MorePage />;
    default:
      return (
        <div className="page">
          <h1>We couldn&apos;t find that page</h1>
          <p className="muted">Please pick a page from the menu.</p>
        </div>
      );
  }
}

/** A ride, driver or rider panel over whatever page is open (?ride=, ?driver=, ?rider=). */
function DetailLayer() {
  const { path, search, navigate } = useRouter();
  const role = useSiteRole();
  const ride = search.get("ride");
  const driver = search.get("driver");
  const rider = search.get("rider");
  const close = useCallback(
    (key: string) => navigate(withParams(path, search, { [key]: null })),
    [navigate, path, search],
  );
  // The ride, driver and rider panels are admin data.
  if (role !== "ADMIN") return null;
  if (ride) return <RideDetail id={ride} onClose={() => close("ride")} />;
  if (driver) return <DriverDetail id={driver} onClose={() => close("driver")} />;
  if (rider) return <RiderDetail id={rider} onClose={() => close("rider")} />;
  return null;
}

/**
 * The admin site: the login gate, then the shell (sidebar or tab bar) with
 * one page per URL. Every page is deep-linkable; back and forward work.
 */
export function App() {
  const { session } = useAuth();
  if (!session) return <LoginScreen />;
  return (
    <InvestorViewProvider>
      <RouterProvider>
        <ToastProvider>
          <Pages />
        </ToastProvider>
      </RouterProvider>
    </InvestorViewProvider>
  );
}

/** The shell and pages, remounted when investor view switches so every page fetches again (masked or not). */
function Pages() {
  const { on } = useInvestorView();
  const role = useSiteRole();
  const { session } = useAuth();
  const { path } = useRouter();
  // The investor's analytics come from /investor routes: the same numbers, nothing personal.
  setAnalyticsBase(role === "INVESTOR" ? "/investor" : "/admin");
  const token = session?.accessToken ?? "";
  // Every page opened goes in the activity log.
  useEffect(() => {
    if (token) recordPageView(token, path);
  }, [token, path]);
  return (
    <Shell key={on ? "investor" : "normal"}>
      <Suspense fallback={<Loading />}>
        <Routes />
        <DetailLayer />
        <NewVersionNote />
      </Suspense>
    </Shell>
  );
}
