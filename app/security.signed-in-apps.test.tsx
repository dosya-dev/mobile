/**
 * Changing the password on the phone: API keys and connected AI apps sign in
 * without it, so the form says how many there are, asks whether they go too,
 * and says afterwards what was removed. The real form and the real requests,
 * against a stand-in for the server.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import SecurityScreen from "./security";
import { API_BASE_URL, setRefreshHandler } from "@/api";
import { toast } from "@/ui/toast";

jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/profile/PasskeysSection", () => ({ PasskeysSection: () => null }));
jest.mock("@/profile/hooks", () => ({
  use2faStatus: () => ({ data: { method: null, totp_enabled: false, recovery_codes_remaining: 0 }, isLoading: false, isError: false, refetch: jest.fn() }),
  useMe: () => ({ data: { has_password: true } }),
  TWO_FA_KEY: ["2fa-status"],
}));
jest.mock("@/auth/biometric", () => ({
  isBiometricAvailable: jest.fn(async () => false),
  getBiometricEnabled: jest.fn(async () => false),
}));
jest.mock("@/auth/appLock", () => ({
  ...jest.requireActual("@/auth/appLock"),
  hasPin: jest.fn(async () => false),
  getLockAfter: jest.fn(async () => 60),
}));
jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("react-native-qrcode-svg", () => ({ __esModule: true, default: () => null }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => {}) }));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;
type Answer = { status: number; body: unknown };
type Key = { id: string; last_used_at: number | null; expires_at: number | null };

const usedToday = (id: string): Key => ({ id, last_used_at: NOW - 60, expires_at: null });
const neverUsed = (id: string): Key => ({ id, last_used_at: null, expires_at: null });
const expired = (id: string): Key => ({ id, last_used_at: null, expires_at: NOW - DAY });
const claude = { id: "g1", clientName: "Claude", workspaceId: "ws_1", workspaceName: "Work", scopes: ["mcp"], createdAt: NOW - DAY };
const chatgpt = { ...claude, id: "g2", clientName: "ChatGPT" };

const keys = (...list: Key[]): Answer => ({ status: 200, body: { ok: true, keys: list } });
const aiApps = (...list: (typeof claude)[]): Answer => ({ status: 200, body: { ok: true, connections: list } });
const changed = (over: Record<string, unknown> = {}): Answer => ({
  status: 200, body: { ok: true, revoked_api_keys: 0, disconnected_ai_apps: 0, ...over },
});

/** What the server answers, and what it was asked. */
let server: { keys: Answer | Promise<Answer>; aiApps: Answer | Promise<Answer>; change: Answer };
let asked: string[];
let sent: Record<string, unknown>[];

const realFetch = globalThis.fetch;
beforeEach(() => {
  // A refused password is a 401 too: the phone renews its token and asks once more.
  setRefreshHandler(async () => "refreshed");
  (toast as jest.Mock).mockClear();
  server = { keys: keys(), aiApps: aiApps(), change: changed() };
  asked = [];
  sent = [];
  globalThis.fetch = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const door = `${init?.method ?? "GET"} ${String(url).slice(API_BASE_URL.length)}`;
    asked.push(door);
    if (door === "PUT /api/me/password") sent.push(JSON.parse(init?.body ?? "{}"));
    const answers: Record<string, Answer | Promise<Answer>> = {
      "GET /api/me/api-keys": server.keys,
      "GET /api/me/ai-connections": server.aiApps,
      "PUT /api/me/password": server.change,
    };
    const { status, body } = await answers[door];
    return { status, ok: status < 400, headers: new Headers(), json: async () => body };
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.useRealTimers();
  setRefreshHandler(null);
  globalThis.fetch = realFetch;
});

const box = () => screen.queryByTestId("pw-sign-out-apps");
const type = (current = "old-password") => {
  fireEvent.changeText(screen.getByTestId("pw-current"), current);
  fireEvent.changeText(screen.getByTestId("pw-new"), "a new passphrase");
  fireEvent.changeText(screen.getByTestId("pw-confirm"), "a new passphrase");
};
const canSave = () => screen.getByTestId("pw-save").props.accessibilityState?.disabled !== true;
/** Fills in the form and waits until it knows what else is signed in. */
const fillIn = async () => {
  render(<SecurityScreen />);
  type();
  await waitFor(() => expect(canSave()).toBe(true));
};
const save = async () => {
  fireEvent.press(screen.getByTestId("pw-save"));
  await waitFor(() => expect(toast).toHaveBeenCalled());
};
const said = () => (toast as jest.Mock).mock.calls.map(([message, kind = "success"]) => [message, kind]);

const KEYS_STOP = "Apps that use a key, like the CLI, rclone, WordPress or Lightroom, stop working until you create a new key for them.";
const AI_APPS_STOP = "AI apps, like Claude or ChatGPT, lose access until you connect them again.";

describe("what the form asks", () => {
  it("asks about a connected AI app when there is no API key at all", async () => {
    server.aiApps = aiApps(claude);
    await fillIn();
    expect(screen.getByText("Also sign out apps and API keys (1 active)")).toBeTruthy();
    expect(screen.getByText(AI_APPS_STOP)).toBeTruthy();
    expect(screen.queryByText(new RegExp("rclone"))).toBeNull();
    expect(box()?.props.value).toBe(true);
  });

  it("counts working keys and AI apps together and says what happens to both", async () => {
    server.keys = keys(usedToday("k1"), usedToday("k2"), expired("k3"));
    server.aiApps = aiApps(claude, chatgpt);
    await fillIn();
    expect(screen.getByText("Also sign out apps and API keys (4 active)")).toBeTruthy();
    expect(screen.getByText(`${KEYS_STOP}\n${AI_APPS_STOP}`)).toBeTruthy();
  });

  it("says nothing about AI apps to somebody who has none", async () => {
    server.keys = keys(usedToday("k1"));
    await fillIn();
    expect(screen.getByText("Also sign out apps and API keys (1 active)")).toBeTruthy();
    expect(screen.getByText(KEYS_STOP)).toBeTruthy();
    expect(screen.queryByText(new RegExp("Claude"))).toBeNull();
  });

  it("asks nothing when nothing else is signed in, an expired key included", async () => {
    server.keys = keys(expired("k1"));
    await fillIn();
    expect(box()).toBeNull();
    await save();
    expect(sent).toEqual([{ current_password: "old-password", new_password: "a new passphrase", revoke_api_keys: false }]);
    expect(said()).toEqual([["Password updated", "success"]]);
  });

  it("leaves keys that are in daily use alone unless asked, with an AI app next to them too", async () => {
    server.keys = keys(usedToday("k1"));
    server.aiApps = aiApps(claude);
    await fillIn();
    expect(box()?.props.value).toBe(false);
    await save();
    expect(sent[0].revoke_api_keys).toBe(false);
  });

  it("starts with the choice on when a key was never used", async () => {
    server.keys = keys(usedToday("k1"), neverUsed("k2"));
    await fillIn();
    expect(box()?.props.value).toBe(true);
  });

  it("asks the server only once somebody types, and again for the next change", async () => {
    render(<SecurityScreen />);
    await act(async () => {});
    expect(asked).toEqual([]);
    type();
    await waitFor(() => expect(canSave()).toBe(true));
    expect([...asked].sort()).toEqual(["GET /api/me/ai-connections", "GET /api/me/api-keys"]);
    await save();

    server.aiApps = aiApps(claude);
    type("a new passphrase");
    await waitFor(() => expect(screen.getByText("Also sign out apps and API keys (1 active)")).toBeTruthy());
  });

  it("keeps the choice when the password was wrong", async () => {
    server.aiApps = aiApps(claude);
    server.change = { status: 401, body: { ok: false, error: "Current password is incorrect" } };
    await fillIn();
    fireEvent(box()!, "valueChange", false);
    await save();
    expect(said()).toEqual([["Current password is incorrect", "error"]]);
    expect(box()?.props.value).toBe(false);
  });
});

describe("what goes to the server and what the person reads afterwards", () => {
  it("disconnects the AI app and says so", async () => {
    server.aiApps = aiApps(claude);
    server.change = changed({ disconnected_ai_apps: 1 });
    await fillIn();
    await save();
    expect(sent).toEqual([{ current_password: "old-password", new_password: "a new passphrase", revoke_api_keys: true }]);
    // A dialog, not the short message: there is something to do about it.
    expect(said()).toEqual([["Password updated\nWe disconnected 1 AI app.", "notice"]]);
  });

  it("leaves it connected when the choice is switched off", async () => {
    server.aiApps = aiApps(claude);
    await fillIn();
    fireEvent(box()!, "valueChange", false);
    await save();
    expect(sent[0].revoke_api_keys).toBe(false);
    expect(said()).toEqual([["Password updated", "success"]]);
  });

  it("names keys and AI apps, each with its number", async () => {
    server.keys = keys(neverUsed("k1"), neverUsed("k2"));
    server.aiApps = aiApps(claude, chatgpt);
    server.change = changed({ revoked_api_keys: 2, disconnected_ai_apps: 2 });
    await fillIn();
    await save();
    expect(said()).toEqual([["Password updated\nWe removed 2 API keys.\nWe disconnected 2 AI apps.", "notice"]]);
  });

  it("says how many went when the server ended them but could not count them", async () => {
    server.aiApps = aiApps(claude, chatgpt);
    server.change = changed({ disconnected_ai_apps: null });
    await fillIn();
    await save();
    expect(said()).toEqual([["Password updated\nWe disconnected 2 AI apps.", "notice"]]);
  });

  it("claims nothing about AI apps when the server does not know them yet", async () => {
    server.keys = keys(neverUsed("k1"));
    server.aiApps = aiApps(claude);
    server.change = { status: 200, body: { ok: true, revoked_api_keys: 1 } };
    await fillIn();
    await save();
    expect(said()).toEqual([["Password updated\nWe removed 1 API key.", "notice"]]);
  });
});

describe("when the lists do not come", () => {
  const unavailable: Answer = { status: 503, body: { ok: false, error: "Connected apps could not be loaded. Try again in a moment." } };

  it.each([
    ["the AI apps", () => { server.keys = keys(usedToday("k1")); server.aiApps = unavailable; }],
    ["the API keys", () => { server.keys = unavailable; server.aiApps = aiApps(claude); }],
  ])("signs everything out when it cannot see %s, and says what was removed", async (_what, arrange) => {
    arrange();
    server.change = changed({ revoked_api_keys: 1, disconnected_ai_apps: 1 });
    await fillIn();
    expect(box()).toBeNull();
    await save();
    expect(sent[0].revoke_api_keys).toBe(true);
    expect(said()).toEqual([["Password updated\nWe removed 1 API key.\nWe disconnected 1 AI app.", "notice"]]);
  });

  it("waits with saving until it knows, but not for ever", async () => {
    jest.useFakeTimers();
    server.aiApps = new Promise<Answer>(() => {});
    render(<SecurityScreen />);
    type();
    await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
    expect(canSave()).toBe(false);
    await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(canSave()).toBe(true);
    expect(box()).toBeNull();
  });
});
