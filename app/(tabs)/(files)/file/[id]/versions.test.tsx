import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import VersionsScreen from "./versions";
import { getVersions } from "@/files/api";

const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "f1" }),
  useRouter: () => ({ back: mockBack }),
  Stack: { Screen: () => null },
}));
jest.mock("@/files/api", () => ({ getVersions: jest.fn() }));
const mockGetVersions = getVersions as jest.Mock;

const TWO = { current: 2, versions: [
  { id: "v2", version_number: 2, size_bytes: 20, uploader_name: "A", created_at: 1700000000 },
  { id: "v1", version_number: 1, size_bytes: 10, uploader_name: "A", created_at: 1699990000 },
] };

const wrap = (ui: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } })}>{ui}</QueryClientProvider>
);

beforeEach(() => {
  mockGetVersions.mockReset();
  mockBack.mockReset();
});

describe("VersionsScreen", () => {
  it("lists versions with the current one marked", async () => {
    mockGetVersions.mockResolvedValue(TWO);
    render(wrap(<VersionsScreen />));
    await waitFor(() => expect(screen.getByText(/Version 2/)).toBeTruthy());
    expect(screen.getByText(/Current/)).toBeTruthy();
    expect(screen.getByText(/Version 1/)).toBeTruthy();
  });

  it("shows a spinner while loading", () => {
    mockGetVersions.mockReturnValue(new Promise(() => {}));
    render(wrap(<VersionsScreen />));
    expect(screen.getByTestId("versions-loading")).toBeTruthy();
  });

  it("says there are no earlier versions when only the current one exists, and goes back to the file", async () => {
    mockGetVersions.mockResolvedValue({ current: 1, versions: [TWO.versions[1]].map((v) => ({ ...v, version_number: 1 })) });
    render(wrap(<VersionsScreen />));
    expect(await screen.findByText("No earlier versions yet")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back to file" }));
    expect(mockBack).toHaveBeenCalled();
  });

  it("shows the error state, not the empty copy, when the read fails, and Try again reads again", async () => {
    mockGetVersions.mockRejectedValueOnce(new Error("offline"));
    render(wrap(<VersionsScreen />));
    expect(await screen.findByText("We couldn't load the versions")).toBeTruthy();
    expect(screen.queryByText("No earlier versions yet")).toBeNull();
    mockGetVersions.mockResolvedValue(TWO);
    fireEvent.press(screen.getByTestId("versions-error-retry"));
    await waitFor(() => expect(screen.getByText(/Version 1/)).toBeTruthy());
  });
});
