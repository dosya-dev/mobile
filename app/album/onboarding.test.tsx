import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
// null: the count never arrives (still loading).
let mockTotal: number | null = 0;
const mockCount = jest.fn();
jest.mock("@/album/api", () => ({
  countLibraryPhotos: (ws: string) => {
    mockCount(ws);
    return mockTotal === null ? new Promise(() => {}) : Promise.resolve(mockTotal);
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockPeople = { mode: "none" };
  mockParams = { ws: "w1" };
  mockTotal = 0;
});

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><AlbumOnboarding /></QueryClientProvider>);
}

const press = (id: string) => fireEvent.press(screen.getByTestId(id));
// The pager's scrollToIndex is a no-op in tests; Next sets the slide itself.
const next = () => press("album-intro-next");

describe("Album intro", () => {
  it("has three slides in the Vault intro's pager", () => {
    mount();
    expect(screen.getByTestId("album-intro-slide-home")).toBeTruthy();
    expect(screen.getByTestId("album-intro-slide-backup")).toBeTruthy();
    expect(screen.getByTestId("album-intro-slide-move")).toBeTruthy();
    expect(screen.getByTestId("album-intro-dots")).toBeTruthy();
  });

  it("marks itself seen for the workspace as soon as it opens", async () => {
    mount();
    await waitFor(() => expect(mockStore.get(albumOnboardedKey("w1"))).toBe("1"));
  });

  it("slide 1 shows the photo count and Show my photos, which closes it, seen", async () => {
    mockTotal = 3204;
    mount();
    await waitFor(() => expect(screen.getByTestId("album-intro-count")).toHaveTextContent("We found 3,204 photos already in your Files"));
    expect(mockCount).toHaveBeenCalledWith("w1");
    expect(screen.getByText("Your photos get a home")).toBeTruthy();
    expect(screen.getByTestId("album-intro-show")).toHaveTextContent("Show my photos");
    press("album-intro-show");
    expect(mockBack).toHaveBeenCalled();
    expect(mockStore.get(albumOnboardedKey("w1"))).toBe("1");
  });

  it("slide 1 says Photos from your files and Continue when there are no photos", async () => {
    mockTotal = 0;
    mount();
    await act(async () => {});
    expect(screen.getByTestId("album-intro-count")).toHaveTextContent("Photos from your files");
    expect(screen.getByTestId("album-intro-show")).toHaveTextContent("Continue");
  });

  it("slide 1 says Continue while the count is still loading", () => {
    mockTotal = null;
    mount();
    expect(screen.getByTestId("album-intro-count")).toHaveTextContent("Photos from your files");
    expect(screen.getByTestId("album-intro-show")).toHaveTextContent("Continue");
  });

  it("Skip closes it, seen", async () => {
    mount();
    press("album-intro-skip");
    expect(mockBack).toHaveBeenCalled();
    await waitFor(() => expect(mockStore.get(albumOnboardedKey("w1"))).toBe("1"));
  });

  it("slide 2: Set up backup opens the backup settings and moves on to slide 3", () => {
    mount();
    next();
    expect(screen.getByTestId("album-intro-setup-backup")).toBeTruthy();
    expect(screen.getByText("Back up this phone")).toBeTruthy();
    press("album-intro-setup-backup");
    expect(mockPush).toHaveBeenCalledWith("/backup-settings");
    expect(screen.getByTestId("album-intro-start-move")).toBeTruthy();
  });

  it("slide 3: Start the move opens the web Takeout import; the way into Album closes it, with no Skip on the last slide", async () => {
    mount();
    next();
    next();
    expect(screen.getByText("Move from Google Photos")).toBeTruthy();
    expect(screen.queryByTestId("album-intro-skip")).toBeNull();
    expect(screen.queryByText(/iCloud/)).toBeNull();
    press("album-intro-start-move");
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(GOOGLE_TAKEOUT_IMPORT_URL);
    expect(GOOGLE_TAKEOUT_IMPORT_URL).toBe("https://app.dosya.dev/integrations/google-takeout");
    expect(mockBack).not.toHaveBeenCalled();
    press("album-intro-show");
    expect(mockBack).toHaveBeenCalled();
  });

  it("back steps to the previous slide", () => {
    mount();
    next();
    press("onboarding-back");
    expect(screen.getByTestId("album-intro-home")).toBeTruthy();
  });

  it("leaves People out of the intro even while Personas needs setting up", () => {
    mockPeople = { mode: "setup", locked: false };
    mount();
    next();
    next();
    expect(screen.queryByText("Who's in your photos?")).toBeNull();
  });

  describe("People on its own (only=people)", () => {
    beforeEach(() => {
      mockParams = { ws: "w1", only: "people" };
      mockPeople = { mode: "setup", locked: false };
    });

    it("shows only the People step", () => {
      mount();
      expect(screen.getByTestId("album-onb-people")).toBeTruthy();
      expect(screen.getByText("Who's in your photos?")).toBeTruthy();
      expect(screen.getByText("We need your Vault passphrase to find people in your photos. Faces stay encrypted on your devices.")).toBeTruthy();
      expect(screen.queryByTestId("album-intro-pager")).toBeNull();
    });

    it("Set up gives way to Personas", () => {
      mount();
      expect(screen.getByTestId("album-onb-primary")).toHaveTextContent("Set up");
      press("album-onb-primary");
      expect(mockReplace).toHaveBeenCalledWith("/personas");
    });

    it("says Unlock Vault when the Vault is locked", () => {
      mockPeople = { mode: "setup", locked: true };
      mount();
      expect(screen.getByTestId("album-onb-primary")).toHaveTextContent("Unlock Vault");
    });

    it("Not now closes it", () => {
      mount();
      press("album-onb-secondary");
      expect(mockBack).toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it("closes itself once Personas no longer needs setting up", () => {
      mockPeople = { mode: "faces", count: 2 };
      mount();
      expect(mockBack).toHaveBeenCalled();
    });
  });
});
