import { useState, type ReactNode } from "react";
import { Linking } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { renderRouter, waitFor } from "expo-router/testing-library";
import { Stack } from "expo-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import type { DriverScheduleResponse, DriverScheduledCarView } from "@rida/shared";
import { AuthProvider, useAuth } from "../auth/AuthContext";
import { installFakeServer } from "./fakeServer";
import { freshLaunch, storeRefreshToken } from "./routes";
// The driver app's real card and Schedule tab, and the rider app's Home entry card.
import { ScheduledCarCard, routeSummary } from "../../../../apps/driver/components/schedule/ScheduledCarCard";
import DriverScheduleScreen, { dayTabLabel } from "../../../../apps/driver/app/(tabs)/schedule";
import { ScheduleAheadCard } from "../../../../apps/rider/components/schedule/ScheduleAheadCard";

/**
 * The driver's scheduled trip card: the time, total and "you get", Leave by,
 * a route summary, and every rider in stop order with seats, pickup,
 * drop-off (one shared line when all go to the same place) and Call — the
 * same tel: call a trip uses. And the rider's Home "Schedule ahead" card.
 */

jest.mock("../realtime/socket", () => ({
  getRideSocket: () => ({ on: () => {}, off: () => {} }),
  subscribeToRide: jest.fn(),
  unsubscribeFromRide: jest.fn(),
  resetRideSocket: jest.fn(),
}));

const at = (h: number, m = 0) => new Date(Date.UTC(2031, 0, 6, h, m)).toISOString();

const CAR: DriverScheduledCarView = {
  carId: "c1",
  arriveBy: at(9, 30),
  leaveBy: at(9, 8),
  status: "ACCEPTED",
  seats: 3,
  carSeats: 4,
  farePesewas: 2100,
  driverSharePesewas: 1785,
  pickupArea: "Pentagon +1",
  dropoffArea: "Balme Library +1",
  label: "Scheduled · 9:30 AM · 3 seats · GH₵21",
  mine: true,
  canAccept: false,
  note: null,
  riders: [
    { firstName: "Ama", seats: 2, pickupLabel: "Pentagon", dropoffLabel: "Balme Library", coming: true, phone: "+233990000001" },
    { firstName: "Esi", seats: 1, pickupLabel: "TF Hall", dropoffLabel: "JQB", coming: false, phone: "+233990000003" },
  ],
  dropoffOrder: ["JQB", "Balme Library"],
  route: { pickups: 2, dropoffs: 2, meters: 2400 },
  rideId: null,
};

function wrap(node: React.ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;
}

describe("the driver's scheduled card", () => {
  it("time, total and you get, Leave by, route summary; riders in stop order with their own drop-offs and Call", async () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await render(wrap(<ScheduledCarCard car={CAR} source="SCHEDULE" />));
    expect(screen.getByText("9:30 AM")).toBeOnTheScreen();
    expect(screen.getByText("GH₵21")).toBeOnTheScreen();
    expect(screen.getByText("you get GH₵17.85")).toBeOnTheScreen();
    expect(screen.getByText("Leave by 9:08 AM")).toBeOnTheScreen();
    expect(screen.getByText(/2 pickups · 2 drop-offs · 2\.4 km/)).toBeOnTheScreen();
    // Stop order as the server sent it: Ama first, then Esi.
    expect(screen.getByTestId("scheduled-rider-0")).toHaveTextContent(/Ama · 2 seats · coming/);
    expect(screen.getByTestId("scheduled-rider-1")).toHaveTextContent(/Esi/);
    expect(screen.getByText("Drop-off: Balme Library")).toBeOnTheScreen();
    expect(screen.getByText("Drop-off: JQB")).toBeOnTheScreen();
    await act(async () => void (await fireEvent.press(screen.getByTestId("call-rider-1"))));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^tel:/));
    open.mockRestore();
  });

  it("everyone to the same place: one drop-off line", async () => {
    const same = { ...CAR, riders: CAR.riders.map((r) => ({ ...r, dropoffLabel: "Balme Library" })) };
    await render(wrap(<ScheduledCarCard car={same} source="SCHEDULE" />));
    expect(screen.getByText("All drop-offs: Balme Library")).toBeOnTheScreen();
    expect(screen.queryByText(/^Drop-off:/)).toBeNull();
  });

  it("an open car: from and to, and Accept with the total", async () => {
    await render(wrap(<ScheduledCarCard car={{ ...CAR, mine: false, canAccept: true, riders: [], leaveBy: null }} source="POPUP" />));
    expect(screen.getByText("Accept · GH₵21")).toBeOnTheScreen();
    expect(screen.getByText("Pentagon +1 → Balme Library +1")).toBeOnTheScreen();
    expect(screen.queryByText(/Leave by/)).toBeNull();
    expect(routeSummary(null)).toBeNull();
  });
});

describe("the driver's Schedule tab", () => {
  jest.setTimeout(30_000);

  function Root({ children }: { children?: ReactNode }) {
    const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <QueryClientProvider client={client}>
          <AuthProvider>{children ?? <Stack screenOptions={{ headerShown: false }} />}</AuthProvider>
        </QueryClientProvider>
      </GestureHandlerRootView>
    );
  }

  async function openTab(answer: DriverScheduleResponse) {
    await freshLaunch();
    const server = installFakeServer("DRIVER");
    server.routes["GET /driver/scheduled"] = () => answer;
    await storeRefreshToken(server.issue().refreshToken);
    const SignedIn = () => (useAuth().user ? <DriverScheduleScreen /> : null);
    await renderRouter({ _layout: () => <Root />, "(tabs)/schedule": SignedIn }, { initialUrl: "/schedule" });
    for (let i = 0; i < 5; i++) await act(async () => void jest.advanceTimersByTime(500));
    jest.useRealTimers();
    await waitFor(() => expect(server.calls).toContain("GET /driver/scheduled"), { timeout: 8000 });
  }

  // Server time: 6 Jan 2031, 18:00 (Accra). Today's open car at 7 PM; tomorrow's two at 8 and 9:30 AM.
  const serverTime = new Date(Date.UTC(2031, 0, 6, 18)).toISOString();
  const tomorrowAt = (h: number, m = 0) => new Date(Date.UTC(2031, 0, 7, h, m)).toISOString();
  const open = (carId: string, arriveBy: string, extra: Partial<DriverScheduledCarView> = {}): DriverScheduledCarView => ({
    ...CAR,
    carId,
    arriveBy,
    status: "OPEN",
    mine: false,
    canAccept: true,
    riders: [],
    leaveBy: null,
    label: "",
    ...extra,
  });

  it("a Today / Tomorrow switch with counts; tomorrow's cars for planning, no Accept until their day", async () => {
    await openTab({
      online: true,
      mine: [],
      open: [open("today-1", at(19))],
      tomorrow: [
        open("tom-2", tomorrowAt(9, 30), { canAccept: false, note: "For planning. Opens to drivers tomorrow.", seats: 2, farePesewas: 1400 }),
        open("tom-1", tomorrowAt(8), { canAccept: false, note: "For planning. Opens to drivers tomorrow.", seats: 3, farePesewas: 2100 }),
      ],
      serverTime,
    });
    expect(await screen.findByText("Tomorrow · 2", {}, { timeout: 8000 })).toBeOnTheScreen();
    expect(screen.getByText("Today · 1")).toBeOnTheScreen();
    // Today first: its open car can be accepted; tomorrow's aren't shown until the switch.
    expect(screen.getAllByText(/^Accept · /)).toHaveLength(1);
    expect(screen.queryByText("For planning. Opens to drivers tomorrow.")).toBeNull();
    await act(async () => void (await fireEvent.press(screen.getByLabelText("Tomorrow · 2"))));
    expect(screen.queryByText(/^Accept · /)).toBeNull();
    expect(screen.getAllByText("For planning. Opens to drivers tomorrow.")).toHaveLength(2);
    expect(screen.getByText("8:00 AM")).toBeOnTheScreen();
    expect(screen.getByText("9:30 AM")).toBeOnTheScreen();
    expect(screen.getByText("Booked so far, to help you plan. They open to drivers tomorrow, the same way as today's.")).toBeOnTheScreen();
    // In time order: 8:00 before 9:30.
    const times = screen.getAllByText(/^(8:00|9:30) AM$/).map((n) => n.props.children);
    expect(times).toEqual(["8:00 AM", "9:30 AM"]);
  });

  it("nothing booked for tomorrow (or an older server)", async () => {
    await openTab({ online: true, mine: [], open: [], serverTime });
    expect(await screen.findByText("No open scheduled cars", {}, { timeout: 8000 })).toBeOnTheScreen();
    await act(async () => void (await fireEvent.press(screen.getByLabelText("Tomorrow · 0"))));
    expect(screen.getByText("Nothing booked for tomorrow yet")).toBeOnTheScreen();
    expect(dayTabLabel("today", null)).toBe("Today");
  });

  it("a car the driver gave back: Take it back", async () => {
    await openTab({
      online: true,
      mine: [],
      open: [open("back-1", at(19), { takeBack: true, note: "You gave this trip back. You can take it again while no other driver has it." })],
      serverTime,
    });
    expect(await screen.findByText("Take it back · GH₵21", {}, { timeout: 8000 })).toBeOnTheScreen();
    expect(screen.getByText("You gave this trip back. You can take it again while no other driver has it.")).toBeOnTheScreen();
  });
});

describe("the rider's Home entry", () => {
  it("'Schedule ahead' with its one line", async () => {
    const onPress = jest.fn();
    await render(<ScheduleAheadCard onPress={onPress} />);
    expect(screen.getByText("Schedule ahead")).toBeOnTheScreen();
    expect(screen.getByText("Book ahead for faster pickup. Join a car before it arrives.")).toBeOnTheScreen();
    expect(screen.getByText("Schedule")).toBeOnTheScreen();
    await act(async () => void (await fireEvent.press(screen.getByTestId("schedule-ahead"))));
    expect(onPress).toHaveBeenCalled();
  });
});
