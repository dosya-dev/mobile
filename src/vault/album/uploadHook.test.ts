import { setVaultAlbumUploadHandler, vaultAlbumUploaded, type VaultAlbumUpload } from "./uploadHook";

const upload = (spaceId = "ws-1"): VaultAlbumUpload => ({ spaceId, fileId: "f1", folderId: "root", name: "a.jpg", fileUri: "file:///a.jpg" });

describe("vault album upload hook", () => {
  it("returning from a subfolder keeps the Space root's handler", () => {
    const root = jest.fn();
    const sub = jest.fn();
    const offRoot = setVaultAlbumUploadHandler("ws-1", root);
    const offSub = setVaultAlbumUploadHandler("ws-1", sub);
    vaultAlbumUploaded(upload());
    expect(sub).toHaveBeenCalledTimes(1);
    expect(root).not.toHaveBeenCalled();
    offSub();
    vaultAlbumUploaded(upload());
    expect(root).toHaveBeenCalledTimes(1);
    offRoot();
    vaultAlbumUploaded(upload());
    expect(root).toHaveBeenCalledTimes(1);
  });

  it("an older screen unmounting first does not remove the newer one", () => {
    const a = jest.fn();
    const b = jest.fn();
    const offA = setVaultAlbumUploadHandler("ws-1", a);
    const offB = setVaultAlbumUploadHandler("ws-1", b);
    offA();
    vaultAlbumUploaded(upload());
    expect(b).toHaveBeenCalledTimes(1);
    offB();
    offB();
  });

  it("ignores an upload for another Space, and a throwing handler", () => {
    const h = jest.fn(() => { throw new Error("boom"); });
    const off = setVaultAlbumUploadHandler("ws-1", h);
    vaultAlbumUploaded(upload("ws-2"));
    expect(h).not.toHaveBeenCalled();
    expect(() => vaultAlbumUploaded(upload())).not.toThrow();
    off();
  });
});
