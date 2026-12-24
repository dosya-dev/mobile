import { AppState } from "react-native";
import * as Network from "expo-network";

const store: Record<string, string> = {};
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async (k: string, v: string) => { store[k] = v; }),
  getItemAsync: jest.fn(async (k: string) => (k in store ? store[k] : null)),
  deleteItemAsync: jest.fn(async (k: string) => { delete store[k]; }),
}));
jest.mock("expo-network", () => ({ addNetworkStateListener: jest.fn() }));
jest.mock("./api", () => ({ mobileLogout: jest.fn(), fetchMe: jest.fn() }));
jest.mock("@/api", () => ({
  setTokenProvider: jest.fn(),
  setRefreshHandler: jest.fn(),
  ApiError: jest.requireActual("../api/errors").ApiError,
}));
jest.mock("@/filesProvider/link", () => ({
  relinkFilesProvider: jest.fn(async () => {}),
  unlinkFilesProvider: jest.fn(async () => {}),
}));

import * as SecureStore from "expo-secure-store";
import { mobileLogout } from "./api";
import { useAuthStore } from "./authStore";
import { watchPendingSignOuts } from "./pendingSignOut";
import { loadTokens, saveTokens } from "./tokenStore";

/**
 * Signing out works without a network, but the server has to hear of it: the
 * session it did not end stays open, and the phone goes on showing the
 * notifications of the person who left.
 */
const logout = mobileLogout as jest.Mock;
/** The refresh tokens whose sign-out was sent, in order. */
const sent = () => logout.mock.calls.map((call) => call[0]);
const offline = async () => { throw new Error("Network request failed"); };
const settle = () => new Promise<void>((r) => setTimeout(r, 0));

let becomeActive: (state: string) => void;
let networkChanged: (e: { isConnected: boolean }) => void;
let stop: (() => void) | null = null;

/** What the root layout does at every start of the app. */
async function startApp() {
  stop = watchPendingSignOuts();
  await settle();
}

async function signOutAs(refresh: string) {
  await saveTokens({ access: `access-of-${refresh}`, refresh });
  useAuthStore.setState({ status: "signedIn", user: { id: refresh } as never });
  await useAuthStore.getState().signOut();
}

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  logout.mockReset().mockResolvedValue(undefined);
  jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, fn: (s: string) => void) => {
    becomeActive = fn;
    return { remove: () => { becomeActive = () => {}; } };
  }) as never);
  (Network.addNetworkStateListener as jest.Mock).mockReset().mockImplementation((fn) => {
    networkChanged = fn;
    return { remove: () => { networkChanged = () => {}; } };
  });
});
afterEach(() => { stop?.(); stop = null; });

describe("a sign-out the server did not hear of", () => {
  it("is sent again at the next start, once", async () => {
    logout.mockImplementationOnce(offline);
    await signOutAs("r1");
    expect(useAuthStore.getState().status).toBe("signedOut");
    expect(await loadTokens()).toBeNull();

    await startApp();
    expect(sent()).toEqual(["r1", "r1"]);

    stop?.();
    await startApp();
    expect(sent()).toEqual(["r1", "r1"]);
    expect(store).toEqual({});
  });

  it("is kept while the server cannot be reached, and sent when the app comes to the front", async () => {
    logout.mockImplementation(offline);
    await signOutAs("r1");
    await startApp();
    becomeActive("background");
    await settle();
    expect(sent()).toEqual(["r1", "r1"]);

    logout.mockResolvedValue(undefined);
    becomeActive("active");
    await settle();
    expect(sent()).toEqual(["r1", "r1", "r1"]);
    expect(store).toEqual({});
  });

  it("is sent when the network returns while the sign-in screen is open", async () => {
    await startApp();
    logout.mockImplementationOnce(offline);
    await signOutAs("r1");
    networkChanged({ isConnected: false });
    await settle();
    expect(sent()).toEqual(["r1"]);
    networkChanged({ isConnected: true });
    await settle();
    expect(sent()).toEqual(["r1", "r1"]);
  });

  it("is sent for everybody who left, and one that fails does not hold up the others", async () => {
    logout.mockImplementation(offline);
    await signOutAs("r1");
    await signOutAs("r2");
    logout.mockReset().mockImplementation(async (refresh: string) => { if (refresh === "r1") await offline(); });
    await startApp();
    expect(sent()).toEqual(["r1", "r2"]);

    logout.mockReset().mockResolvedValue(undefined);
    becomeActive("active");
    await settle();
    expect(sent()).toEqual(["r1"]);
    expect(store).toEqual({});
  });

  it("is not lost when it happens while an older one is being sent", async () => {
    logout.mockImplementationOnce(offline);
    await signOutAs("r1");
    let answer = () => {};
    logout.mockImplementationOnce(() => new Promise<void>((r) => { answer = r; }));
    await startApp();

    logout.mockImplementationOnce(offline);
    const second = signOutAs("r2");
    answer();
    await second;
    await settle();
    becomeActive("active");
    await settle();
    expect(sent()).toEqual(["r1", "r1", "r2", "r2"]);
    expect(store).toEqual({});
  });

  it("never touches the session of whoever signs in next", async () => {
    logout.mockImplementationOnce(offline);
    await signOutAs("r1");
    await saveTokens({ access: "a2", refresh: "r2" });
    await startApp();
    expect(sent()).toEqual(["r1", "r1"]);
    expect(await loadTokens()).toEqual({ access: "a2", refresh: "r2" });
  });
});

it("a sign-out the server confirmed leaves nothing behind", async () => {
  await signOutAs("r1");
  await startApp();
  expect(sent()).toEqual(["r1"]);
  expect(store).toEqual({});
});

it("a phone that cannot write to its store still signs out", async () => {
  await saveTokens({ access: "a", refresh: "r1" });
  useAuthStore.setState({ status: "signedIn", user: { id: "u1" } as never });
  (SecureStore.setItemAsync as jest.Mock).mockImplementationOnce(async () => { throw new Error("Could not encrypt the value"); });
  logout.mockImplementationOnce(offline);
  await useAuthStore.getState().signOut();
  expect(useAuthStore.getState().status).toBe("signedOut");
  expect(await loadTokens()).toBeNull();
});
