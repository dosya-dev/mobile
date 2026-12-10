import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import GroupsScreen from "./groups";
import { getGroups, type Group } from "@/groups/api";
import { useWorkspaceStore } from "@/files/workspaceStore";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/groups/api", () => ({ getGroups: jest.fn(), createGroup: jest.fn(), deleteGroup: jest.fn() }));

const mockGet = getGroups as jest.MockedFunction<typeof getGroups>;
const group = (id: string): Group => ({ id, name: `Group ${id}`, color: "#22c55e", folders: [], files: [] } as unknown as Group);

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><GroupsScreen /></QueryClientProvider>);
}

describe("GroupsScreen empty and error states", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useWorkspaceStore.setState({ activeId: "w1" });
  });

  it("with no groups, the empty state carries the explainer and the New group button", async () => {
    mockGet.mockResolvedValue([]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("groups-empty")).toBeTruthy());
    expect(screen.getByTestId("groups-empty-title")).toHaveTextContent("No groups yet");
    // One New group button, not the header one plus the pill.
    expect(screen.getAllByTestId("groups-new")).toHaveLength(1);
  });

  it("a failed load is an error with Try again, never the empty copy", async () => {
    mockGet.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([group("g1")]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("groups-error")).toBeTruthy());
    expect(screen.queryByTestId("groups-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("groups-error-retry"));
    await waitFor(() => expect(screen.getByTestId("group-g1")).toBeTruthy());
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
