/**
 * A background wake (a relaunch, a processing slot, a worker) reads the
 * session itself: nothing has mounted the UI that calls hydrate(). Before the
 * phone's first unlock the keychain cannot be read, and that must come back
 * as "locked" - not as a sign-out, which would end the chain of wakes and
 * purge the account's data from a headless process.
 */
jest.mock("./tokenStore", () => ({
  saveTokens: jest.fn(), loadTokens: jest.fn(async () => null), clearTokens: jest.fn(),
  saveUser: jest.fn(), loadUser: jest.fn(async () => null),
}));
jest.mock("./lastMethod", () => ({ setLastMethod: jest.fn(), getLastMethod: jest.fn() }));

import { useAuthStore, getAccessToken, getLastSessionDropReason } from "./authStore";

const store = jest.requireMock("./tokenStore") as { loadTokens: jest.Mock; loadUser: jest.Mock; clearTokens: jest.Mock };

beforeEach(() => {
  store.loadTokens.mockReset();
  store.loadUser.mockReset();
  store.loadUser.mockResolvedValue(null);
  store.clearTokens.mockClear();
  useAuthStore.setState({ status: "loading", user: null, pending2fa: null, pendingVerificationEmail: null, error: null });
});

describe("hydrateForBackground()", () => {
  it("answers locked on a keychain that cannot be read, and leaves the status alone", async () => {
    store.loadTokens.mockRejectedValue(new Error("User interaction is not allowed."));
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("locked");
    expect(useAuthStore.getState().status).toBe("loading");
    expect(getLastSessionDropReason()).toBeNull();
    expect(store.clearTokens).not.toHaveBeenCalled();
  });

  it("leaves a signed-in status signed in when the read fails", async () => {
    useAuthStore.setState({ status: "signedIn", user: { id: "u1" } as never });
    store.loadTokens.mockRejectedValue(new Error("errSecInteractionNotAllowed"));
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("locked");
    expect(useAuthStore.getState().status).toBe("signedIn");
  });

  it("answers none on a readable, empty keychain", async () => {
    store.loadTokens.mockResolvedValue(null);
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("none");
    expect(getAccessToken()).toBeNull();
  });

  it("answers ready and makes the tokens usable without contacting the server", async () => {
    store.loadTokens.mockResolvedValue({ access: "acc_bg", refresh: "ref_bg" });
    store.loadUser.mockResolvedValue({ id: "u1", email: "a@b.c" });
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("ready");
    expect(getAccessToken()).toBe("acc_bg");
    // The saved profile opens the store when nothing else has decided yet.
    expect(useAuthStore.getState().status).toBe("signedIn");
  });

  it("does not undo a sign-out that happened meanwhile", async () => {
    useAuthStore.setState({ status: "signedOut" });
    store.loadTokens.mockResolvedValue({ access: "acc_bg", refresh: "ref_bg" });
    store.loadUser.mockResolvedValue({ id: "u1" });
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("ready");
    expect(useAuthStore.getState().status).toBe("signedOut");
  });

  it("does not put back tokens a refresh has replaced", async () => {
    // This process holds acc_bg by now; the store still answers with an older pair.
    expect(getAccessToken()).toBe("acc_bg");
    store.loadTokens.mockResolvedValue({ access: "acc_old", refresh: "ref_old" });
    await expect(useAuthStore.getState().hydrateForBackground()).resolves.toBe("ready");
    expect(getAccessToken()).toBe("acc_bg");
  });
});
