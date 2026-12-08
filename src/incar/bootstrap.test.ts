import { hydrateForCarPlay } from "./bootstrap";
import { useAuthStore } from "@/auth/authStore";
import { useWorkspaceStore } from "@/files/workspaceStore";
import * as i18n from "@/lib/i18n";
import { isAppLockEngaged } from "@/auth/appLockSession";

jest.mock("@/auth/authStore", () => ({
  useAuthStore: { getState: jest.fn() },
}));
jest.mock("@/files/workspaceStore", () => ({
  useWorkspaceStore: { getState: jest.fn() },
}));
jest.mock("@/auth/appLockSession", () => ({ isAppLockEngaged: jest.fn(async () => false) }));

describe("hydrateForCarPlay", () => {
  it("hydrates auth and workspace stores and reports signed-in", async () => {
    const authHydrate = jest.fn(async () => {});
    const wsHydrate = jest.fn(async () => {});
    (useAuthStore.getState as jest.Mock).mockReturnValue({ hydrate: authHydrate, status: "signedIn" });
    (useWorkspaceStore.getState as jest.Mock).mockReturnValue({ hydrate: wsHydrate, hydrated: false });
    expect(await hydrateForCarPlay()).toBe("signed-in");
    expect(authHydrate).toHaveBeenCalled();
    expect(wsHydrate).toHaveBeenCalled();
  });

  it("skips workspace hydration when it's already hydrated", async () => {
    const wsHydrate = jest.fn(async () => {});
    (useAuthStore.getState as jest.Mock).mockReturnValue({ hydrate: jest.fn(async () => {}), status: "signedIn" });
    (useWorkspaceStore.getState as jest.Mock).mockReturnValue({ hydrate: wsHydrate, hydrated: true });
    await hydrateForCarPlay();
    expect(wsHydrate).not.toHaveBeenCalled();
  });

  // Strix 2026-12-01 F51: the in-car surfaces sat outside AppLockGate and
  // restored the session from the keychain while the PIN was never entered.
  it("reports locked, without hydrating the workspace, while App lock is engaged", async () => {
    (isAppLockEngaged as jest.Mock).mockResolvedValueOnce(true);
    const wsHydrate = jest.fn(async () => {});
    (useAuthStore.getState as jest.Mock).mockReturnValue({ hydrate: jest.fn(async () => {}), status: "signedIn" });
    (useWorkspaceStore.getState as jest.Mock).mockReturnValue({ hydrate: wsHydrate, hydrated: false });
    expect(await hydrateForCarPlay()).toBe("locked");
    expect(wsHydrate).not.toHaveBeenCalled();
  });

  it("reports signed-out without touching the workspace store when auth fails to hydrate a session", async () => {
    const wsHydrate = jest.fn(async () => {});
    (useAuthStore.getState as jest.Mock).mockReturnValue({ hydrate: jest.fn(async () => {}), status: "signedOut" });
    (useWorkspaceStore.getState as jest.Mock).mockReturnValue({ hydrate: wsHydrate, hydrated: false });
    expect(await hydrateForCarPlay()).toBe("signed-out");
    expect(wsHydrate).not.toHaveBeenCalled();
  });
});

describe("hydrateForCarPlay language", () => {
  it("boots the language before restoring the session", async () => {
    const authHydrate = jest.fn(async () => {});
    (useAuthStore.getState as jest.Mock).mockReturnValue({ hydrate: authHydrate, status: "signedOut" });
    const ensure = jest.spyOn(i18n, "ensureI18n");
    await hydrateForCarPlay();
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(authHydrate.mock.invocationCallOrder[0]);
    ensure.mockRestore();
  });
});