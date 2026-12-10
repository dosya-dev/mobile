import { act, renderHook } from "@testing-library/react-native";
import { useStickyHeaders } from "./useStickyHeaders";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const frames = () => act(() => { jest.advanceTimersByTime(100); });

describe("useStickyHeaders", () => {
  it("holds the headers back until the list has laid out", () => {
    const { result } = renderHook(({ h }) => useStickyHeaders(h), { initialProps: { h: [0, 3] } });
    frames();
    expect(result.current.stickyHeaderIndices).toBeUndefined();
    act(() => result.current.onLoad());
    frames();
    expect(result.current.stickyHeaderIndices).toEqual([0, 3]);
  });

  it("hands over a fresh array after the headers change, so the stuck header is picked again", () => {
    const { result, rerender } = renderHook(({ h }) => useStickyHeaders(h), { initialProps: { h: [0, 3] } });
    act(() => result.current.onLoad());
    frames();
    const before = result.current.stickyHeaderIndices;
    rerender({ h: [0, 3, 9] });
    frames();
    expect(result.current.stickyHeaderIndices).toEqual([0, 3, 9]);
    expect(result.current.stickyHeaderIndices).not.toBe(before);
  });
});
