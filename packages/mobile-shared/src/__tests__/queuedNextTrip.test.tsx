import { Linking } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { QueuedNextTrip } from "@rida/shared";
import { QueuedNextTripCard } from "../../../../apps/driver/components/trip/QueuedNextTripCard";

/**
 * The driver's queued next-trip card (apps/driver/components/trip): Call and
 * Text reach the rider as soon as the trip is accepted, through the same
 * tel:/sms: helpers as a normal trip's stop card; none without a phone (an
 * older server).
 */

const trip = (over: Partial<QueuedNextTrip> = {}): QueuedNextTrip => ({
  rideId: "r1",
  type: "SHARED",
  seats: 1,
  riderFirstName: "Ama",
  riderPhone: "+233 20 111 2222",
  pickupName: "Balme Library",
  dropoffName: "Night Market",
  farePesewas: 700,
  driverSharePesewas: 595,
  minutesToPickup: 9,
  queuedAt: new Date().toISOString(),
  ...over,
});

let opened: string[];

beforeEach(() => {
  opened = [];
  jest.spyOn(Linking, "openURL").mockImplementation(async (url: string) => {
    opened.push(url);
    return true;
  });
});

afterEach(() => jest.restoreAllMocks());

describe("queued next trip card", () => {
  it("Call and Text open the rider's real number", async () => {
    await render(<QueuedNextTripCard trip={trip()} onGiveBack={() => {}} />);
    await fireEvent.press(screen.getByTestId("queued-next-trip-call"));
    await fireEvent.press(screen.getByTestId("queued-next-trip-text"));
    expect(opened).toEqual(["tel:+233201112222", "sms:+233201112222"]);
    expect(screen.getByLabelText("Call Ama")).toBeOnTheScreen();
  });

  it("no phone (an older server): no Call or Text, and Give back still works", async () => {
    const giveBack = jest.fn();
    await render(<QueuedNextTripCard trip={trip({ riderPhone: undefined })} onGiveBack={giveBack} />);
    expect(screen.queryByTestId("queued-next-trip-call")).toBeNull();
    expect(screen.queryByTestId("queued-next-trip-text")).toBeNull();
    await fireEvent.press(screen.getByText("Give back"));
    expect(giveBack).toHaveBeenCalledTimes(1);
  });
});
