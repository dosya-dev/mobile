import { act, render, screen } from "@testing-library/react-native";
import { CastSheet, NO_DEVICES_AFTER_MS } from "./CastSheet";

const mockDiscovery = {
  getDevices: jest.fn(async () => []),
  onDevicesUpdated: jest.fn(() => ({ remove: jest.fn() })),
  startDiscovery: jest.fn(async () => {}),
  stopDiscovery: jest.fn(async () => {}),
};
jest.mock("./native", () => ({ googleCast: () => ({ CastContext: { discoveryManager: mockDiscovery } }) }));

const props = {
  visible: true, chromecast: true, airPlay: false,
  onPickDevice: jest.fn(), onAirPlay: jest.fn(), onStop: jest.fn(), onControls: jest.fn(), onClose: jest.fn(),
};

describe("CastSheet with no TV around", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("looks for TVs first, then shows the empty state with what to check", async () => {
    render(<CastSheet {...props} />);
    expect(screen.queryByTestId("cast-none")).toBeNull();
    await act(async () => { jest.advanceTimersByTime(NO_DEVICES_AFTER_MS); });
    expect(screen.getByTestId("cast-none-title")).toHaveTextContent("No TVs found");
    expect(screen.getByTestId("cast-none-body")).toHaveTextContent("Check that your phone and the TV are on the same Wi-Fi.");
  });
});
