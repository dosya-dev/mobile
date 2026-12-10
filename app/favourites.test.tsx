import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import FavouritesScreen from "./favourites";
import { getFavourites } from "@/files/api";
import { useWorkspaceStore } from "@/files/workspaceStore";

const mockNavigate = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: jest.fn(), navigate: mockNavigate }),
}));
jest.mock("@/files/api", () => ({ getFavourites: jest.fn() }));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1" }] }) }));
jest.mock("@/files/FileRow", () => {
  const { Text } = jest.requireActual("react-native");
  return { FileRow: ({ file }: { file: { name: string } }) => <Text>{file.name}</Text> };
});
jest.mock("@/files/FolderRow", () => {
  const { Text } = jest.requireActual("react-native");
  return { FolderRow: ({ folder }: { folder: { name: string } }) => <Text>{folder.name}</Text> };
});
const mockGet = getFavourites as jest.Mock;

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><FavouritesScreen /></QueryClientProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  useWorkspaceStore.setState({ activeId: "w1" });
});

describe("FavouritesScreen", () => {
  it("shows a spinner while loading, not the empty copy", () => {
    mockGet.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(screen.getByTestId("favourites-loading")).toBeTruthy();
    expect(screen.queryByText("Keep what matters close")).toBeNull();
  });

  it("lists favourites", async () => {
    mockGet.mockResolvedValue({ folders: [{ id: "d1", name: "Receipts" }], files: [{ id: "f1", name: "plan.pdf" }] });
    renderScreen();
    expect(await screen.findByText("plan.pdf")).toBeTruthy();
    expect(screen.getByText("Receipts")).toBeTruthy();
    expect(screen.queryByTestId("favourites-empty")).toBeNull();
  });

  it("with none, explains how to add one and goes to Files", async () => {
    mockGet.mockResolvedValue({ folders: [], files: [] });
    renderScreen();
    expect(await screen.findByText("Keep what matters close")).toBeTruthy();
    expect(screen.getByText("Open a file's menu and choose Add to favourites. It stays here, one tap away.")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Go to my files" }));
    expect(mockNavigate).toHaveBeenCalledWith("/(tabs)/(files)");
  });

  it("shows the error state, not the empty copy, when the read fails, and Try again reads again", async () => {
    mockGet.mockRejectedValueOnce(new Error("offline"));
    renderScreen();
    expect(await screen.findByText("We couldn't load your favourites")).toBeTruthy();
    expect(screen.queryByText("Keep what matters close")).toBeNull();
    mockGet.mockResolvedValue({ folders: [], files: [{ id: "f1", name: "plan.pdf" }] });
    fireEvent.press(screen.getByTestId("favourites-error-retry"));
    await waitFor(() => expect(screen.getByText("plan.pdf")).toBeTruthy());
  });
});
