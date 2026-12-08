import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as WebBrowser from "expo-web-browser";
import AlbumOnboarding, { GOOGLE_TAKEOUT_IMPORT_URL } from "./onboarding";
import { albumOnboardedKey } from "@/album/onboardingState";
import type { AlbumPeopleStep } from "@/album/useAlbumPeopleStep";

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockParams: { ws?: string; only?: string } = { ws: "w1" };
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: mockBack, replace: mockReplace }),
  useLocalSearchParams: () => mockParams,
}));
const mockStore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => mockStore.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn(async () => ({ type: "opened" })) }));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumWorkspace: () => ({ wsId: "w1", workspace: null }) }));
let mockPeople: AlbumPeopleStep | null = { mode: "none" };
jest.mock("@/album/useAlbumPeopleStep", () => ({ useAlbumPeopleStep: () => mockPeople }));

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockPeople = { mode: "none" };
  mockParams = { ws: "w1" };
});

const primary = () => fireEvent.press(screen.getByTestId("album-onb-primary"));
const secondary = () => fireEvent.press(screen.getByTestId("album-onb-secondary"));

describe("Album intro", () => {
  it("marks itself seen for the workspace as soon as it opens", async () => {
    render(<AlbumOnboarding />);
    await waitFor(() => expect(mockStore.get(albumOnboardedKey("w1"))).toBe("1"));
  });

  it("walks welcome, backup, import and done, skipping People when Personas is ready and found nobody", () => {
    render(<AlbumOnboarding />);
    expect(screen.getByTestId("album-onb-welcome")).toBeTruthy();
    expect(screen.getByText("Every photo, in one place you own")).toBeTruthy();
    primary();
    expect(screen.getByTestId("album-onb-backup")).toBeTruthy();
    secondary();
    expect(screen.getByTestId("album-onb-import")).toBeTruthy();
    secondary();
    expect(screen.getByTestId("album-onb-done")).toBeTruthy();
    expect(screen.queryByTestId("album-onb-skip")).toBeNull();
    primary();
    expect(mockBack).toHaveBeenCalled();
  });

  it("shows People when Personas has found faces", () => {
    mockPeople = { mode: "faces", count: 3 };
    render(<AlbumOnboarding />);
    primary();
    secondary();
    secondary();
    expect(screen.getByTestId("album-onb-people")).toBeTruthy();
    expect(screen.getByText("We found 3 people in your photos. Name them to find them in Album.")).toBeTruthy();
    primary();
    expect(mockPush).toHaveBeenCalledWith("/personas");
    expect(screen.getByTestId("album-onb-done")).toBeTruthy();
  });

  it("always shows People while Personas has no Vault passphrase yet, and Set up opens Personas", () => {
    mockPeople = { mode: "setup", locked: false };
    render(<AlbumOnboarding />);
    primary();
    secondary();
    secondary();
    expect(screen.getByTestId("album-onb-people")).toBeTruthy();
    expect(screen.getByText("Who's in your photos?")).toBeTruthy();
    expect(screen.getByText("We need your Vault passphrase to find people in your photos. Faces stay encrypted on your devices.")).toBeTruthy();
    expect(screen.getByTestId("album-onb-primary")).toHaveTextContent("Set up");
    primary();
    expect(mockPush).toHaveBeenCalledWith("/personas");
    expect(screen.getByTestId("album-onb-done")).toBeTruthy();
  });

  it("says Unlock Vault when the Vault is locked, and Not now moves on", () => {
    mockPeople = { mode: "setup", locked: true };
    render(<AlbumOnboarding />);
    primary();
    secondary();
    secondary();
    expect(screen.getByTestId("album-onb-primary")).toHaveTextContent("Unlock Vault");
    secondary();
    expect(mockPush).not.toHaveBeenCalledWith("/personas");
    expect(screen.getByTestId("album-onb-done")).toBeTruthy();
  });

  describe("People on its own (only=people)", () => {
    beforeEach(() => {
      mockParams = { ws: "w1", only: "people" };
      mockPeople = { mode: "setup", locked: false };
    });

    it("shows only the People step, with no progress or Skip", () => {
      render(<AlbumOnboarding />);
      expect(screen.getByTestId("album-onb-people")).toBeTruthy();
      expect(screen.queryByTestId("album-onb-progress")).toBeNull();
      expect(screen.queryByTestId("album-onb-skip")).toBeNull();
    });

    it("Set up gives way to Personas", () => {
      render(<AlbumOnboarding />);
      primary();
      expect(mockReplace).toHaveBeenCalledWith("/personas");
    });

    it("Not now closes it", () => {
      render(<AlbumOnboarding />);
      secondary();
      expect(mockBack).toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it("closes itself once Personas no longer needs setting up", () => {
      mockPeople = { mode: "faces", count: 2 };
      render(<AlbumOnboarding />);
      expect(mockBack).toHaveBeenCalled();
    });
  });

  it("Set up backup opens the backup settings", () => {
    render(<AlbumOnboarding />);
    primary();
    primary();
    expect(mockPush).toHaveBeenCalledWith("/backup-settings");
    expect(screen.getByTestId("album-onb-import")).toBeTruthy();
  });

  it("Google Photos opens the web Takeout import page, and there is no iCloud option", () => {
    render(<AlbumOnboarding />);
    secondary(); // "Coming from Google Photos?" jumps to the import step
    expect(screen.getByTestId("album-onb-import")).toBeTruthy();
    expect(screen.queryByText(/iCloud/)).toBeNull();
    primary();
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(GOOGLE_TAKEOUT_IMPORT_URL);
    expect(GOOGLE_TAKEOUT_IMPORT_URL).toBe("https://app.dosya.dev/integrations/google-takeout");
  });

  it("Skip closes the intro from any step", () => {
    render(<AlbumOnboarding />);
    fireEvent.press(screen.getByTestId("album-onb-skip"));
    expect(mockBack).toHaveBeenCalled();
  });
});
