const mockPlayer = { replaceAsync: jest.fn(async () => {}), replace: jest.fn() };
jest.mock("expo-video", () => ({
  useVideoPlayer: jest.fn(() => mockPlayer),
}));

import { renderHook } from "@testing-library/react-native";
import { useVideoPlayer } from "expo-video";
import { useAsyncVideoPlayer } from "./useAsyncVideoPlayer";

beforeEach(() => jest.clearAllMocks());

// Building the asset where the player is created blocked the main thread on
// iOS: Sentry has 2 s hangs inside VideoAsset.init while a video was opening.
it("creates the player empty and hands the source over asynchronously", () => {
  renderHook(() => useAsyncVideoPlayer({ uri: "https://r2.test/v.mp4", headers: { Authorization: "Bearer t" } }));
  expect((useVideoPlayer as jest.Mock).mock.calls[0][0]).toBeNull();
  expect(mockPlayer.replaceAsync).toHaveBeenCalledWith({ uri: "https://r2.test/v.mp4", headers: { Authorization: "Bearer t" } });
  expect(mockPlayer.replace).not.toHaveBeenCalled();
});

it("does not reload a source that is the same by value on the next render", () => {
  const { rerender } = renderHook(({ uri }: { uri: string }) => useAsyncVideoPlayer({ uri }), { initialProps: { uri: "a" } });
  rerender({ uri: "a" });
  expect(mockPlayer.replaceAsync).toHaveBeenCalledTimes(1);
  rerender({ uri: "b" });
  expect(mockPlayer.replaceAsync).toHaveBeenCalledTimes(2);
  expect(mockPlayer.replaceAsync).toHaveBeenLastCalledWith({ uri: "b" });
});

it("a failed load does not reject into the void", async () => {
  mockPlayer.replaceAsync.mockRejectedValueOnce(new Error("404"));
  renderHook(() => useAsyncVideoPlayer("https://r2.test/gone.mp4"));
  await Promise.resolve();
});
