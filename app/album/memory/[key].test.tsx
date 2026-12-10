import { AccessibilityInfo } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import MemoryStoryScreen, { MEMORY_PHOTO_MS, monthDayOf } from "./[key]";
import { createAlbum, dismissMemory, getMemoryItems, hideFromMemories, undismissMemory } from "@/album/api";
import { toast } from "@/ui/toast";
import { finishSheetDismissal } from "@/ui/sheetTesting";
import { __setLayoutRtlForTests } from "@/lib/direction";
import type { LibraryItem } from "@/library/api";

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ push: mockPush, back: mockBack, replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ key: "otd:2023-12-09" }),
}));
jest.mock("@/album/useAlbumEnabled", () => ({ useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1" } }) }));
jest.mock("@/album/api", () => ({
  ...jest.requireActual("@/album/api"),
  getMemoryItems: jest.fn(),
  dismissMemory: jest.fn(),
  undismissMemory: jest.fn(),
  hideFromMemories: jest.fn(),
  createAlbum: jest.fn(),
}));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/auth/authStore", () => ({ ...jest.requireActual("@/auth/authStore"), getAccessToken: () => "tok" }));

const mockItems = getMemoryItems as jest.Mock;
const mockDismiss = dismissMemory as jest.Mock;
const mockUndismiss = undismissMemory as jest.Mock;
const mockHide = hideFromMemories as jest.Mock;
const mockCreate = createAlbum as jest.Mock;
const mockToast = toast as jest.Mock;

const CARD = { key: "otd:2023-12-09", kind: "on_this_day", title_parts: { years_ago: 3, window: "day" }, from: 1, to: 2, count: 3, cover_file_id: "f1" };
// 2023-12-09 12:00 UTC: the same calendar day in every zone from -11 to +11.
const DAY = Date.UTC(2023, 11, 9, 12) / 1000;
const photo = (id: string, over: Partial<LibraryItem> = {}) =>
  ({ id, name: `${id}.jpg`, mime_type: "image/jpeg", extension: "jpg", taken_at: DAY, ...over }) as LibraryItem;

let reduceMotion = false;
const WIDTH = 300;

let lastQc: QueryClient;
function renderStory() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  lastQc = qc;
  return render(<QueryClientProvider client={qc}><MemoryStoryScreen /></QueryClientProvider>);
}

/** Lets the items read and the reduced-motion answer land. */
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

async function openStory() {
  renderStory();
  await settle();
  await waitFor(() => expect(screen.getByTestId("memory-stage")).toBeTruthy());
  fireEvent(screen.getByTestId("memory-stage"), "layout", { nativeEvent: { layout: { width: WIDTH, height: 600, x: 0, y: 0 } } });
}

const position = () => screen.getByTestId("memory-stage").props.accessibilityValue.text as string;
const tapAt = (x: number) => fireEvent.press(screen.getByTestId("memory-stage"), { nativeEvent: { locationX: x } });

beforeEach(() => {
  // Fake timers throughout: the progress bar's animation then never ticks outside act().
  jest.useFakeTimers();
  jest.clearAllMocks();
  reduceMotion = false;
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() => Promise.resolve(reduceMotion));
  mockItems.mockResolvedValue({ card: CARD, items: [photo("f1"), photo("f2"), photo("f3")] });
  mockDismiss.mockResolvedValue(undefined);
  mockUndismiss.mockResolvedValue(undefined);
  mockHide.mockResolvedValue(undefined);
  mockCreate.mockResolvedValue({ id: "alb_9" });
});
afterEach(() => {
  __setLayoutRtlForTests(null);
  jest.useRealTimers();
});

describe("memory story", () => {
  it("reads the card's items and shows its title and position", async () => {
    await openStory();
    expect(mockItems).toHaveBeenCalledWith("w1", "otd:2023-12-09", expect.objectContaining({ date: expect.any(String) }));
    expect(screen.getByText("3 years ago")).toBeTruthy();
    expect(position()).toBe("Photo 1 of 3");
  });

  it("LTR: the end third goes next, the start third goes back, the middle does nothing", async () => {
    await openStory();
    tapAt(WIDTH - 10);
    expect(position()).toBe("Photo 2 of 3");
    tapAt(WIDTH / 2);
    expect(position()).toBe("Photo 2 of 3");
    tapAt(10);
    expect(position()).toBe("Photo 1 of 3");
    tapAt(10);
    expect(position()).toBe("Photo 1 of 3");
  });

  it("RTL: the zones swap (the left third goes next, the right third goes back)", async () => {
    __setLayoutRtlForTests(true);
    await openStory();
    tapAt(10);
    expect(position()).toBe("Photo 2 of 3");
    tapAt(WIDTH - 10);
    expect(position()).toBe("Photo 1 of 3");
  });

  it("screen reader: increment and decrement step through", async () => {
    await openStory();
    fireEvent(screen.getByTestId("memory-stage"), "accessibilityAction", { nativeEvent: { actionName: "increment" } });
    expect(position()).toBe("Photo 2 of 3");
    fireEvent(screen.getByTestId("memory-stage"), "accessibilityAction", { nativeEvent: { actionName: "decrement" } });
    expect(position()).toBe("Photo 1 of 3");
  });

  it("moves on after 5 s, and the last photo stays", async () => {
    await openStory();
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS - 100); });
    expect(position()).toBe("Photo 1 of 3");
    act(() => { jest.advanceTimersByTime(200); });
    expect(position()).toBe("Photo 2 of 3");
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS * 3); });
    expect(position()).toBe("Photo 3 of 3");
  });

  it("with reduced motion a 5 s timer does not advance", async () => {
    reduceMotion = true;
    await openStory();
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS * 3); });
    expect(position()).toBe("Photo 1 of 3");
    tapAt(WIDTH - 10);
    expect(position()).toBe("Photo 2 of 3");
  });

  it("a long press holds the pause until release, and keeps the time that was left", async () => {
    await openStory();
    act(() => { jest.advanceTimersByTime(3000); });
    fireEvent(screen.getByTestId("memory-stage"), "longPress");
    expect(screen.getByTestId("memory-pause").props.accessibilityLabel).toBe("Play");
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS * 2); });
    expect(position()).toBe("Photo 1 of 3");
    fireEvent(screen.getByTestId("memory-stage"), "pressOut");
    expect(screen.getByTestId("memory-pause").props.accessibilityLabel).toBe("Pause");
    act(() => { jest.advanceTimersByTime(1900); });
    expect(position()).toBe("Photo 1 of 3");
    act(() => { jest.advanceTimersByTime(200); });
    expect(position()).toBe("Photo 2 of 3");
  });

  it("the pause button pauses until pressed again", async () => {
    await openStory();
    fireEvent.press(screen.getByTestId("memory-pause"));
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS * 2); });
    expect(position()).toBe("Photo 1 of 3");
    fireEvent.press(screen.getByTestId("memory-pause"));
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS + 10); });
    expect(position()).toBe("Photo 2 of 3");
  });

  it("opening the menu pauses the story", async () => {
    await openStory();
    fireEvent.press(screen.getByTestId("memory-more"));
    expect(screen.getByTestId("memory-pause").props.accessibilityLabel).toBe("Play");
    act(() => { jest.advanceTimersByTime(MEMORY_PHOTO_MS * 2); });
    expect(position()).toBe("Photo 1 of 3");
  });

  async function pick(label: string) {
    fireEvent.press(screen.getByTestId("memory-more"));
    fireEvent.press(screen.getByLabelText(label));
    finishSheetDismissal();
    await settle();
  }

  it("Save as album makes a private Story album of the card's photos, with Open on the toast", async () => {
    await openStory();
    await pick("Save as album");
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith("w1", { title: "3 years ago", layout: "story", fileIds: ["f1", "f2", "f3"] }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith("We saved this memory as an album.", "success", expect.objectContaining({ label: "Open album" })));
    mockToast.mock.calls[0][2].onPress();
    expect(mockPush).toHaveBeenCalledWith({ pathname: "/album/[id]", params: { id: "alb_9" } });
  });

  it("Hide this memory dismisses the card, closes without an error, and Undo takes it back", async () => {
    await openStory();
    await pick("Hide this memory");
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith("w1", "otd:2023-12-09"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    expect(screen.queryByTestId("memory-error")).toBeNull();
    const [msg, kind, action] = mockToast.mock.calls[0];
    expect([msg, kind, action.label]).toEqual(["We won't show this memory again.", "success", "Undo"]);
    await act(async () => { action.onPress(); });
    expect(mockUndismiss).toHaveBeenCalledWith("w1", "otd:2023-12-09");
    expect(mockItems).toHaveBeenCalledTimes(1);
  });

  it("Don't show this photo hides the current photo and the story keeps going without it", async () => {
    await openStory();
    tapAt(WIDTH - 10);
    await pick("Don't show this photo in Memories");
    await waitFor(() => expect(mockHide).toHaveBeenCalledWith("w1", ["f2"]));
    await waitFor(() => expect(position()).toBe("Photo 2 of 2"));
    expect(mockToast).toHaveBeenCalledWith("We won't show this photo in Memories.");
    expect(screen.queryByTestId("memory-error")).toBeNull();
    expect(mockBack).not.toHaveBeenCalled();
    // The items are never re-read after a write.
    expect(mockItems).toHaveBeenCalledTimes(1);
  });

  it("Don't show memories from this day dismisses day:MM-DD of the current photo, with Undo", async () => {
    mockItems.mockResolvedValue({ card: CARD, items: [photo("f1"), photo("f2", { taken_at: Date.UTC(2024, 1, 29, 12) / 1000 })] });
    await openStory();
    tapAt(WIDTH - 10);
    await pick("Don't show memories from this day");
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith("w1", "day:02-29"));
    await waitFor(() => expect(mockBack).toHaveBeenCalled());
    const [msg, , action] = mockToast.mock.calls[0];
    expect(msg).toBe("We won't show memories from this day.");
    await act(async () => { action.onPress(); });
    expect(mockUndismiss).toHaveBeenCalledWith("w1", "day:02-29");
  });

  it("a read with no photos left is an empty state, not the error", async () => {
    mockItems.mockResolvedValue({ card: CARD, items: [] });
    renderStory();
    expect(await screen.findByTestId("memory-empty")).toBeTruthy();
    expect(screen.queryByTestId("memory-error")).toBeNull();
    expect(screen.getByText("No photos left in this memory")).toBeTruthy();
    fireEvent.press(screen.getByTestId("memory-empty-close"));
    expect(mockBack).toHaveBeenCalled();
  });

  it("Try again after a failed read reads the memory again", async () => {
    mockItems.mockRejectedValueOnce(new Error("429"));
    renderStory();
    expect(await screen.findByTestId("memory-error")).toBeTruthy();
    fireEvent.press(screen.getByText("Try again"));
    await waitFor(() => expect(mockItems).toHaveBeenCalledTimes(2));
  });

  it("a failed read says so, with Try again", async () => {
    mockItems.mockRejectedValue(new Error("429"));
    renderStory();
    expect(await screen.findByTestId("memory-error")).toBeTruthy();
    expect(screen.getByText("We couldn't load this memory. Try again.")).toBeTruthy();
  });
});

describe("memory story, final review", () => {
  it("fixes the day when it opens: crossing midnight does not re-read the card for the new day", async () => {
    jest.setSystemTime(new Date(2026, 11, 9, 23, 59, 50));
    await openStory();
    expect(mockItems).toHaveBeenCalledTimes(1);
    expect(mockItems.mock.calls[0][2]).toEqual(expect.objectContaining({ date: "2026-12-09" }));
    act(() => { jest.advanceTimersByTime(20_000); });
    tapAt(WIDTH - 10);
    fireEvent.press(screen.getByTestId("memory-pause"));
    await settle();
    expect(mockItems).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("memory-error")).toBeNull();
  });

  it("does not re-read its photos on reconnect", async () => {
    await openStory();
    act(() => { jest.advanceTimersByTime(60_000); });
    await act(async () => { onlineManager.setOnline(false); onlineManager.setOnline(true); });
    await settle();
    expect(mockItems).toHaveBeenCalledTimes(1);
  });

  it("keeps showing its photos when a re-read fails", async () => {
    await openStory();
    mockItems.mockRejectedValue(new Error("Memory not found"));
    await act(async () => { await lastQc.refetchQueries({ queryKey: ["album-memories", "w1"] }).catch(() => {}); });
    await act(async () => { jest.advanceTimersByTime(50); });
    await settle();
    // The re-read did fail; the story still has its photos.
    expect(lastQc.getQueryCache().findAll({ queryKey: ["album-memories", "w1"] })[0].state.status).toBe("error");
    expect(mockItems).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("memory-error")).toBeNull();
    expect(position()).toBe("Photo 1 of 3");
  });

  it("announces the title once: the stage carries the position, not the title again", async () => {
    await openStory();
    expect(screen.getByTestId("memory-stage").props.accessibilityLabel).toBeUndefined();
    expect(position()).toBe("Photo 1 of 3");
  });

  it("marks a video with a small corner badge, not a centred play glyph", async () => {
    mockItems.mockResolvedValue({ card: CARD, items: [photo("v1", { name: "v1.mp4", mime_type: "video/mp4", extension: "mp4" }), photo("f2")] });
    await openStory();
    expect(screen.getByTestId("memory-video-badge")).toBeTruthy();
    expect(screen.queryByTestId("memory-video-play")).toBeNull();
    tapAt(WIDTH - 10);
    expect(screen.queryByTestId("memory-video-badge")).toBeNull();
  });
});

describe("monthDayOf", () => {
  it("reads a wall-clock date in UTC digits", () => {
    expect(monthDayOf(photo("a", { taken_at: Date.UTC(2023, 11, 31, 23, 30) / 1000, taken_is_wall_clock: true } as Partial<LibraryItem>))).toBe("12-31");
  });
});
