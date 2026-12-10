import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import BlockedPeopleScreen from "./blocked-people";
import { listBlocks } from "@/moderation/api";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/moderation/api", () => ({
  BLOCKS_KEY: ["me", "blocks"],
  listBlocks: jest.fn(),
  unblockPerson: jest.fn(),
}));

const mockList = listBlocks as jest.MockedFunction<typeof listBlocks>;

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><BlockedPeopleScreen /></QueryClientProvider>);
}

describe("BlockedPeopleScreen empty and error states", () => {
  beforeEach(() => jest.clearAllMocks());

  it("with nobody blocked, shows the empty state with the explainer as its line", async () => {
    mockList.mockResolvedValue([]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("blocked-empty")).toBeTruthy());
    expect(screen.getByTestId("blocked-empty-title")).toHaveTextContent("Nobody is blocked");
    // The explainer is the empty state's line now, not printed twice.
    expect(screen.getAllByText(/people you block/)).toHaveLength(1);
  });

  it("a failed load is an error with Try again, never the empty copy", async () => {
    mockList.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([{ id: "u1", name: "Ada", email: "ada@x.com" } as never]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("blocked-error")).toBeTruthy());
    expect(screen.queryByTestId("blocked-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("blocked-error-retry"));
    await waitFor(() => expect(screen.getByTestId("blocked-u1")).toBeTruthy());
    expect(mockList).toHaveBeenCalledTimes(2);
  });
});
