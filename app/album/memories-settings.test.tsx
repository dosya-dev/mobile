import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import MemoriesSettingsScreen from "./memories-settings";
import { ApiError } from "@/api/errors";
import { getMemoryPrefs, setMemoriesOff, undismissMemory, unhideFromMemories } from "@/album/api";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
let mockOn = true;
let mockAlbumOn = true;
jest.mock("@/album/useAlbumEnabled", () => ({
  useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1" } }),
  useAlbumEnabled: () => mockAlbumOn,
  useAlbumMemoriesEnabled: () => mockOn,
}));
jest.mock("@/album/api", () => ({
  ...jest.requireActual("@/album/api"),
  getMemoryPrefs: jest.fn(),
  setMemoriesOff: jest.fn(),
  undismissMemory: jest.fn(),
  unhideFromMemories: jest.fn(),
}));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/auth/authStore", () => ({ ...jest.requireActual("@/auth/authStore"), getAccessToken: () => "tok" }));

const mockPrefs = getMemoryPrefs as jest.Mock;
const mockSetOff = setMemoriesOff as jest.Mock;
const mockUndismiss = undismissMemory as jest.Mock;
const mockUnhide = unhideFromMemories as jest.Mock;

const PREFS = {
  memories_off: false,
  hidden_days: ["02-29"],
  dismissed: [{ key: "month:2026-11", created_at: 1 }],
  hidden_files: [{ id: "f9", name: "beach.jpg", mime_type: "image/jpeg", extension: "jpg", taken_at: 1 }],
};

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><MemoriesSettingsScreen /></QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockOn = true;
  mockAlbumOn = true;
  mockPrefs.mockResolvedValue(PREFS);
  mockSetOff.mockResolvedValue(undefined);
  mockUndismiss.mockResolvedValue(undefined);
  mockUnhide.mockResolvedValue(undefined);
});

describe("Memories settings", () => {
  it("lists what was hidden, by date", async () => {
    renderScreen();
    expect(await screen.findByText("November 2026")).toBeTruthy();
    expect(screen.getByText("February 29")).toBeTruthy();
    expect(screen.getByTestId("show-again-file-f9")).toBeTruthy();
  });

  it("the switch turns Memories off, and on again", async () => {
    renderScreen();
    const sw = await screen.findByTestId("memories-switch");
    expect(sw.props.value).toBe(true);
    fireEvent(sw, "valueChange", false);
    await waitFor(() => expect(mockSetOff).toHaveBeenCalledWith("w1", true));
  });

  it("the switch shows off when Memories are off, and turns them on", async () => {
    mockPrefs.mockResolvedValue({ ...PREFS, memories_off: true });
    renderScreen();
    const sw = await screen.findByTestId("memories-switch");
    expect(sw.props.value).toBe(false);
    fireEvent(sw, "valueChange", true);
    await waitFor(() => expect(mockSetOff).toHaveBeenCalledWith("w1", false));
  });

  it("Show again undoes a hidden memory, a hidden day and a hidden photo", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("show-again-month:2026-11"));
    await waitFor(() => expect(mockUndismiss).toHaveBeenCalledWith("w1", "month:2026-11"));
    await waitFor(() => expect(screen.getByTestId("show-again-day:02-29").props.accessibilityState.disabled).toBe(false));
    fireEvent.press(screen.getByTestId("show-again-day:02-29"));
    await waitFor(() => expect(mockUndismiss).toHaveBeenCalledWith("w1", "day:02-29"));
    await waitFor(() => expect(screen.getByTestId("show-again-file-f9").props.accessibilityState.disabled).toBe(false));
    fireEvent.press(screen.getByTestId("show-again-file-f9"));
    await waitFor(() => expect(mockUnhide).toHaveBeenCalledWith("w1", ["f9"]));
  });

  it("an empty list says nothing is hidden", async () => {
    mockPrefs.mockResolvedValue({ memories_off: false, hidden_days: [], dismissed: [], hidden_files: [] });
    renderScreen();
    expect(await screen.findAllByText("Nothing hidden")).toHaveLength(3);
  });

  it("a 403 is a calm note, never a retry", async () => {
    mockPrefs.mockRejectedValue(new ApiError("Forbidden", 403));
    renderScreen();
    expect(await screen.findByTestId("memories-no-access")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("another failure offers Try again", async () => {
    mockPrefs.mockRejectedValue(new Error("boom"));
    renderScreen();
    expect(await screen.findByTestId("memories-settings-error")).toBeTruthy();
    expect(screen.getByText("We couldn't load your Memories settings")).toBeTruthy();
    expect(screen.queryByText("Nothing hidden")).toBeNull();
    const calls = mockPrefs.mock.calls.length;
    fireEvent.press(screen.getByTestId("memories-settings-error-retry"));
    await waitFor(() => expect(mockPrefs.mock.calls.length).toBeGreaterThan(calls));
  });

  it("does not read the prefs while Memories are not enabled, and says Memories (not Album) are not available", async () => {
    mockOn = false;
    renderScreen();
    expect(screen.getByTestId("memories-settings-off")).toBeTruthy();
    expect(screen.getByText("Memories are not available in this workspace.")).toBeTruthy();
    expect(mockPrefs).not.toHaveBeenCalled();
  });

  it("says Album is not available when Album itself is off", async () => {
    mockOn = false;
    mockAlbumOn = false;
    renderScreen();
    expect(screen.getByText("Album is not available in this workspace.")).toBeTruthy();
    expect(mockPrefs).not.toHaveBeenCalled();
  });
});
