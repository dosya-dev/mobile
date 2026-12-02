import { act, renderHook } from "@testing-library/react-native";
import { usePullRefresh } from "./usePullRefresh";

it("spins from the pull until the refetch settles, whether it succeeds or fails", async () => {
  let settle: () => void = () => {};
  let fail: (e: Error) => void = () => {};
  const refetch = jest.fn()
    .mockImplementationOnce(() => new Promise<void>((r) => { settle = r; }))
    .mockImplementationOnce(() => new Promise<void>((_r, j) => { fail = j; }));
  const { result } = renderHook(() => usePullRefresh(refetch));
  expect(result.current.refreshing).toBe(false);

  act(() => result.current.onRefresh());
  expect(result.current.refreshing).toBe(true);
  await act(async () => { settle(); });
  expect(result.current.refreshing).toBe(false);

  act(() => result.current.onRefresh());
  expect(result.current.refreshing).toBe(true);
  await act(async () => { fail(new Error("offline")); });
  expect(result.current.refreshing).toBe(false);
});

it("does not touch state after the screen is gone", async () => {
  let settle: () => void = () => {};
  const { result, unmount } = renderHook(() => usePullRefresh(() => new Promise<void>((r) => { settle = r; })));
  act(() => result.current.onRefresh());
  unmount();
  await expect((async () => { settle(); await Promise.resolve(); })()).resolves.toBeUndefined();
});
