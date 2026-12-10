import { StaticMapImageManager } from "@maplibre/maplibre-react-native";
import { hasBasemap } from "@/map/api";
import { MAX_SNAPSHOTS, peekTripSnapshot, resetTripSnapshots, SNAP_TIMEOUT_MS, snapshotKey, tripSnapshot } from "./tripSnapshot";

jest.mock("@/map/api", () => ({ hasBasemap: jest.fn(async () => true) }));

const createImage = StaticMapImageManager.createImage as unknown as jest.Mock;
const mockedBasemap = hasBasemap as jest.Mock;
const route = [{ latitude: 36.2, longitude: 29.64 }, { latitude: 36.62, longitude: 29.12 }];
const other = [{ latitude: 41, longitude: 29 }, { latitude: 40, longitude: 32.8 }];

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  resetTripSnapshots();
  createImage.mockReset();
  createImage.mockResolvedValue("data:image/png;base64,AAAA");
  mockedBasemap.mockReset();
  mockedBasemap.mockResolvedValue(true);
});

describe("tripSnapshot", () => {
  it("asks the snapshotter for a half-size, logo-free picture at the framed camera", async () => {
    const snap = await tripSnapshot(route, true);
    expect(snap.uri).toBe("data:image/png;base64,AAAA");
    expect(snap.points).toHaveLength(2);
    expect(createImage).toHaveBeenCalledTimes(1);
    const opts = createImage.mock.calls[0][0];
    expect(opts).toMatchObject({ width: 160, height: 120, output: "base64", logo: false });
    expect(opts.center).toHaveLength(2);
    expect(typeof opts.zoom).toBe("number");
    expect(opts.bounds).toBeUndefined();
    // The no-labels style with the basemap, in the theme asked for.
    expect(opts.mapStyle.layers.some((l: { type: string }) => l.type === "symbol")).toBe(false);
    expect(opts.mapStyle.sources.protomaps).toBeTruthy();
  });

  it("adds the data: prefix when a platform returns bare base64", async () => {
    createImage.mockResolvedValueOnce("BBBB");
    expect((await tripSnapshot(route, false)).uri).toBe("data:image/png;base64,BBBB");
  });

  it("makes each picture once per theme and stops", async () => {
    await tripSnapshot(route, true);
    await tripSnapshot(route, true);
    expect(createImage).toHaveBeenCalledTimes(1);
    expect(peekTripSnapshot(snapshotKey(route, true))).toBeTruthy();
    expect(peekTripSnapshot(snapshotKey(route, false))).toBeUndefined();
    await tripSnapshot(route, false);
    expect(createImage).toHaveBeenCalledTimes(2);
  });

  it("runs one job at a time", async () => {
    const first = deferred<string>();
    createImage.mockReturnValueOnce(first.promise);
    const a = tripSnapshot(route, true);
    const b = tripSnapshot(other, true);
    await flush();
    expect(createImage).toHaveBeenCalledTimes(1);
    first.resolve("data:image/png;base64,A");
    await a;
    await b;
    expect(createImage).toHaveBeenCalledTimes(2);
  });

  it("a failed job neither blocks the next nor sticks in the cache", async () => {
    createImage.mockRejectedValueOnce(new Error("gl"));
    await expect(tripSnapshot(route, true)).rejects.toThrow("gl");
    await expect(tripSnapshot(other, true)).resolves.toBeTruthy();
    expect(peekTripSnapshot(snapshotKey(route, true))).toBeUndefined();
    await expect(tripSnapshot(route, true)).resolves.toBeTruthy();
    expect(createImage).toHaveBeenCalledTimes(3);
  });

  it("rejects without a snapshot when the basemap is missing", async () => {
    mockedBasemap.mockResolvedValue(false);
    await expect(tripSnapshot(route, true)).rejects.toThrow("no basemap");
    expect(createImage).not.toHaveBeenCalled();
  });

  it("checks the basemap once, not per card", async () => {
    await tripSnapshot(route, true);
    await tripSnapshot(other, true);
    expect(mockedBasemap).toHaveBeenCalledTimes(1);
  });

  it("rejects a single stop: no route, no picture", async () => {
    await expect(tripSnapshot([route[0]], true)).rejects.toThrow();
    expect(createImage).not.toHaveBeenCalled();
  });

  it("gives up on a snapshot that never answers (Android only logs failures)", async () => {
    jest.useFakeTimers();
    try {
      createImage.mockReturnValueOnce(new Promise(() => {}));
      const hung = tripSnapshot(route, true);
      const next = tripSnapshot(other, true);
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(SNAP_TIMEOUT_MS + 1);
      await expect(hung).rejects.toThrow("timed out");
      jest.useRealTimers();
      await expect(next).resolves.toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps at most MAX_SNAPSHOTS pictures, dropping the least recently used", async () => {
    const trip = (i: number) => [{ latitude: i / 10, longitude: 0 }, { latitude: i / 10, longitude: 1 }];
    for (let i = 0; i < MAX_SNAPSHOTS; i++) await tripSnapshot(trip(i), true);
    await tripSnapshot(trip(0), true); // touch the oldest
    await tripSnapshot(trip(MAX_SNAPSHOTS), true);
    expect(peekTripSnapshot(snapshotKey(trip(0), true))).toBeTruthy();
    expect(peekTripSnapshot(snapshotKey(trip(1), true))).toBeUndefined();
    expect(peekTripSnapshot(snapshotKey(trip(MAX_SNAPSHOTS), true))).toBeTruthy();
  });
});
