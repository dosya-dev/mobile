import {
  clampScale, maxOffset, clampOffset, offsetForFocal, doubleTapTarget, DOUBLE_TAP_SCALE, MAX_SCALE,
} from "./zoomMath";

describe("zoomMath", () => {
  it("keeps the scale between fit and 5x", () => {
    expect(clampScale(0.4)).toBe(1);
    expect(clampScale(3)).toBe(3);
    expect(clampScale(9)).toBe(MAX_SCALE);
  });

  it("lets a zoomed photo move only as far as its overflow", () => {
    expect(maxOffset(400, 1)).toBe(0);
    expect(maxOffset(400, 2)).toBe(200);
    expect(clampOffset(500, 400, 2)).toBe(200);
    expect(clampOffset(-500, 400, 2)).toBe(-200);
    expect(clampOffset(50, 400, 1)).toBe(0);
  });

  it("keeps the point under the fingers still while zooming", () => {
    // Stage 400 wide, finger at x=300 (100 right of centre), 1x -> 2x.
    const x = offsetForFocal(300, 400, 1, 0, 2);
    // The content point 100 right of centre is drawn at 100*2 + x from centre:
    expect(100 * 2 + x).toBe(100);
    // From an already-zoomed, moved state the same holds.
    const x2 = offsetForFocal(300, 400, 2, x, 4);
    const content = (100 - x) / 2;
    expect(content * 4 + x2).toBeCloseTo(100);
  });

  it("double-tap zooms in on the tapped point, inside the stage, and back out", () => {
    const stage = { width: 400, height: 800 };
    const zoomed = doubleTapTarget({ x: 300, y: 400 }, stage, { scale: 1, x: 0, y: 0 });
    expect(zoomed.scale).toBe(DOUBLE_TAP_SCALE);
    expect(zoomed.x).toBe(-150); // 100 right of centre * (2.5 - 1), pulled left
    expect(zoomed.y).toBe(0);
    // A tap in the corner is clamped so the photo's edge stays on the stage edge.
    const corner = doubleTapTarget({ x: 0, y: 0 }, stage, { scale: 1, x: 0, y: 0 });
    expect(corner.x).toBe(maxOffset(400, DOUBLE_TAP_SCALE));
    expect(corner.y).toBe(maxOffset(800, DOUBLE_TAP_SCALE));
    expect(doubleTapTarget({ x: 10, y: 10 }, stage, zoomed)).toEqual({ scale: 1, x: 0, y: 0 });
  });
});
