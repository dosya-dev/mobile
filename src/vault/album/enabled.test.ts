jest.mock("@/vault/engine", () => ({ createVaultEngine: () => ({}) }));
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));

import { albumVaultEnabledFor } from "./enabled";

const ws = (over: Record<string, number | undefined> = {}) => ({ id: "gw-1", album_enabled: 1, album_vault_enabled: 1, ...over });

describe("albumVaultEnabledFor", () => {
  it("is on only when the Space's scope workspace has both switches on", () => {
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, [ws()])).toBe(true);
  });

  it("is off for an unscoped Space", () => {
    expect(albumVaultEnabledFor({ globalWorkspaceId: null }, [ws()])).toBe(false);
  });

  it("is off with album_enabled 0, album_vault_enabled 0 or absent", () => {
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, [ws({ album_enabled: 0 })])).toBe(false);
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, [ws({ album_vault_enabled: 0 })])).toBe(false);
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, [ws({ album_vault_enabled: undefined })])).toBe(false);
  });

  it("is off when the scope workspace is not in the caller's list, the list has not arrived, or the Space is unknown", () => {
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-2" }, [ws()])).toBe(false);
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, undefined)).toBe(false);
    expect(albumVaultEnabledFor(undefined, [ws()])).toBe(false);
  });

  it("reads the SCOPE workspace, never another workspace that happens to have the flag", () => {
    expect(albumVaultEnabledFor({ globalWorkspaceId: "gw-1" }, [{ id: "gw-9", album_enabled: 1, album_vault_enabled: 1 }, ws({ album_vault_enabled: 0 })])).toBe(false);
  });
});
