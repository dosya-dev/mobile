jest.mock("expo-file-system", () => require("@/test-support/memoryExpoFs").createMemoryExpoFs());

import * as FS from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { base64ToBytes, makeThumb } from "./thumbs";

const files = (FS as unknown as { __files: Map<string, Uint8Array> }).__files;
const manipulate = ImageManipulator.manipulate as jest.Mock;

function ctxReturning(dims: { width: number; height: number }, save: jest.Mock) {
  const ctx: { resize: jest.Mock; renderAsync: jest.Mock } = {
    resize: jest.fn(() => ctx),
    renderAsync: jest.fn(async () => ({ ...dims, saveAsync: save, release: jest.fn() })),
  };
  return ctx;
}

describe("makeThumb", () => {
  beforeEach(() => {
    files.clear();
    manipulate.mockReset();
    files.set("file:///cache/vault/ws/f1/a.jpg", new Uint8Array([1, 2, 3, 4]));
  });

  it("makes a 512 px WebP at quality 0.75, returns its bytes and deletes the manipulator's own file", async () => {
    const save = jest.fn(async () => {
      files.set("file:///cache/ImageManipulator/out.webp", new Uint8Array([9]));
      return { uri: "file:///cache/ImageManipulator/out.webp", width: 512, height: 384, base64: "AQID" };
    });
    const probe = ctxReturning({ width: 4000, height: 3000 }, jest.fn());
    const real = ctxReturning({ width: 512, height: 384 }, save);
    manipulate.mockReturnValueOnce(probe).mockReturnValueOnce(real);

    const r = await makeThumb("file:///cache/vault/ws/f1/a.jpg");
    expect(real.resize).toHaveBeenCalledWith({ width: 512 });
    expect(save).toHaveBeenCalledWith({ format: SaveFormat.WEBP, compress: 0.75, base64: true });
    expect(r.thumb).toEqual({ bytes: new Uint8Array([1, 2, 3]), ext: "webp" });
    // No EXIF in these bytes: the size comes from the decode.
    expect(r.meta).toMatchObject({ takenAt: null, width: 4000, height: 3000 });
    expect(files.has("file:///cache/ImageManipulator/out.webp")).toBe(false);
  });

  it("resizes a portrait photo by its height and leaves a small one alone", async () => {
    const save = jest.fn(async () => ({ uri: "file:///x.webp", base64: "AQ==" }));
    const tall = ctxReturning({ width: 300, height: 900 }, save);
    manipulate.mockReturnValueOnce(ctxReturning({ width: 300, height: 900 }, jest.fn())).mockReturnValueOnce(tall);
    await makeThumb("file:///cache/vault/ws/f1/a.jpg");
    expect(tall.resize).toHaveBeenCalledWith({ height: 512 });

    const small = ctxReturning({ width: 200, height: 100 }, save);
    manipulate.mockReturnValueOnce(ctxReturning({ width: 200, height: 100 }, jest.fn())).mockReturnValueOnce(small);
    await makeThumb("file:///cache/vault/ws/f1/a.jpg");
    expect(small.resize).not.toHaveBeenCalled();
  });

  it("gives thumb: null with the meta it could read when the manipulator fails", async () => {
    manipulate.mockImplementation(() => { throw new Error("cannot decode HEIC"); });
    const r = await makeThumb("file:///cache/vault/ws/f1/a.jpg");
    expect(r.thumb).toBeNull();
    expect(r.meta).toEqual({ takenAt: null, lat: null, lng: null, width: null, height: null, orientation: null });
  });

  it("never throws on a file it cannot read at all", async () => {
    manipulate.mockImplementation(() => { throw new Error("no file"); });
    await expect(makeThumb("file:///missing.jpg")).resolves.toEqual({ meta: expect.objectContaining({ takenAt: null }), thumb: null });
  });

  it("base64ToBytes decodes padded and unpadded input", () => {
    expect(Array.from(base64ToBytes("AQID"))).toEqual([1, 2, 3]);
    expect(Array.from(base64ToBytes("AQI="))).toEqual([1, 2]);
    expect(Array.from(base64ToBytes("/w"))).toEqual([255]);
    expect(() => base64ToBytes("**")).toThrow();
  });
});
