import { renderHook } from "@testing-library/react-native";
import { withSpring } from "react-native-reanimated";
import { useSelectedScale } from "./useSelectedScale";

jest.mock("react-native-reanimated", () => {
  const actual = jest.requireActual("react-native-reanimated/mock");
  return {
    ...actual, __esModule: true, default: actual.default ?? actual,
    withSpring: jest.fn((v: number) => v),
    useReducedMotion: () => false,
    // Run the worklet on every render and hand back what it returns.
    useAnimatedStyle: (fn: () => unknown) => fn(),
  };
});

const spring = withSpring as jest.Mock;
type Props = { selected: boolean; id: string };
const hook = (initial: Props) =>
  renderHook(({ selected, id }: Props) => useSelectedScale(selected, 0, id) as unknown as { borderRadius: number; transform: { scale: number }[] }, { initialProps: initial });

beforeEach(() => spring.mockClear());

// A grid mounts hundreds of tiles as it scrolls; a spring each, to the value
// the tile already holds, was most of the UI thread's work.
it("starts no spring for a tile that has never been selected", () => {
  const { result } = hook({ selected: false, id: "a" });
  expect(spring).not.toHaveBeenCalled();
  expect(result.current.transform[0].scale).toBe(1);
});

it("springs on selection and on the way back", () => {
  const { rerender } = hook({ selected: false, id: "a" });
  rerender({ selected: true, id: "a" });
  expect(spring).toHaveBeenCalled();
  spring.mockClear();
  rerender({ selected: false, id: "a" });
  expect(spring).toHaveBeenCalled();
});

// A recycling list re-points a tile at another photo: the new photo's state
// is shown at once, shrunk if it is selected, with nothing animating across.
it("shows a recycled tile's new state at once, selected or not", () => {
  const { result, rerender } = hook({ selected: true, id: "a" });
  spring.mockClear();
  rerender({ selected: false, id: "b" });
  expect(spring).not.toHaveBeenCalled();
  expect(result.current.transform[0].scale).toBe(1);
  rerender({ selected: true, id: "c" });
  expect(spring).not.toHaveBeenCalled();
  expect(result.current.transform[0].scale).toBeLessThan(1);
  // and from there it animates as usual
  rerender({ selected: false, id: "c" });
  expect(spring).toHaveBeenCalled();
});

// An animated style that moves nothing is still re-applied to its view each
// time the list commits. Untouched tiles get one shared plain object instead.
it("hands every tile that has never been selected the same plain style", () => {
  const a = hook({ selected: false, id: "a" });
  const b = hook({ selected: false, id: "b" });
  expect(a.result.current).toBe(b.result.current);
  a.rerender({ selected: true, id: "a" });
  expect(a.result.current).not.toBe(b.result.current);
  // A recycled tile is untouched again.
  a.rerender({ selected: false, id: "z" });
  expect(a.result.current).toBe(b.result.current);
});
