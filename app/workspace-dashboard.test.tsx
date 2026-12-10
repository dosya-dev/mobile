import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import WorkspaceDashboardScreen from "./workspace-dashboard";
import { getWorkspaceDashboard } from "@/workspace-dashboard/api";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => ({ replace: jest.fn() }) }));
jest.mock("@/workspace-dashboard/api", () => {
  const { useQuery } = jest.requireActual("@tanstack/react-query");
  const getWorkspaceDashboard = jest.fn();
  return {
    getWorkspaceDashboard,
    useWorkspaceDashboard: () => useQuery({ queryKey: ["workspace-dashboard"], queryFn: () => getWorkspaceDashboard() }),
  };
});

const mockGet = getWorkspaceDashboard as jest.Mock;
const data = (owned: unknown[] = []) => ({
  ok: true,
  total: { limit_bytes: 10_000, used_bytes: 0, free_bytes: 10_000 },
  sources: [{ kind: "plan", label: "Free plan", bytes: 10_000, meta: {} }],
  owned,
  shared: [],
});

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><WorkspaceDashboardScreen /></QueryClientProvider>);
}

describe("WorkspaceDashboardScreen empty and error states", () => {
  beforeEach(() => jest.clearAllMocks());

  it("owning no workspace shows the inline empty card", async () => {
    mockGet.mockResolvedValue(data());
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dashboard-owned-empty")).toBeTruthy());
    expect(screen.getByTestId("dashboard-owned-empty-title")).toHaveTextContent("You don't own a workspace yet");
  });

  it("a failed load is an error with Try again, and Try again refetches", async () => {
    mockGet.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(data());
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dashboard-error")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dashboard-error-retry"));
    await waitFor(() => expect(screen.getByTestId("dashboard-owned-empty")).toBeTruthy());
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
