import { requestEmailChange, avatarUrl, getMe, updateLanguage, changePassword, getApiKeys, getAiConnections } from "./api";
import { API_BASE_URL } from "@/api";

function mockFetch(status: number, body: unknown) {
  (globalThis as any).fetch = jest.fn(async () => ({ status, ok: status < 400, headers: new Headers(), json: async () => body }));
}

afterEach(() => jest.restoreAllMocks());

it("maps a pending email change", async () => {
  mockFetch(200, { ok: true, pending: true, new_email: "new@x.com" });
  expect(await requestEmailChange("new@x.com", "pw")).toEqual({ kind: "pending", newEmail: "new@x.com" });
});

it("maps the same-email no-op (server omits `pending`) to `unchanged`", async () => {
  mockFetch(200, { ok: true, email: "same@x.com" });
  expect(await requestEmailChange("same@x.com", "pw")).toEqual({ kind: "unchanged", email: "same@x.com" });
});

it("surfaces a wrong-password error", async () => {
  mockFetch(401, { ok: false, error: "Incorrect password" });
  await expect(requestEmailChange("new@x.com", "bad")).rejects.toThrow("Incorrect password");
});

describe("avatarUrl", () => {
  it("builds the endpoint url", () => {
    expect(avatarUrl()).toBe(`${API_BASE_URL}/api/me/avatar`);
  });
  it("appends a cache-bust (the response is cached for an hour and the url is stable)", () => {
    expect(avatarUrl(42)).toBe(`${API_BASE_URL}/api/me/avatar?t=42`);
  });
});

it("unwraps the nested user from GET /api/me", async () => {
  const user = {
    id: "u1", email: "a@b.com", name: "A", initials: "AB", avatar_url: null,
    preferred_language: "en", ui_theme: "default", ui_mode: "system",
    created_at: 1700000000, email_verified_at: 1700000000, workspace_count: 2,
  };
  mockFetch(200, { ok: true, user });
  expect(await getMe()).toEqual(user);
});

it("saves the app language with PUT /api/me/language", async () => {
  mockFetch(200, { ok: true, locale: "de" });
  await updateLanguage("de");
  const [url, init] = (globalThis as any).fetch.mock.calls[0];
  expect(String(url)).toBe(`${API_BASE_URL}/api/me/language`);
  expect(init.method).toBe("PUT");
  expect(JSON.parse(init.body)).toEqual({ locale: "de" });
});

describe("changing the password", () => {
  const request = () => {
    const [url, init] = (globalThis as any).fetch.mock.calls[0];
    return { url: String(url), method: init.method, body: JSON.parse(init.body) };
  };

  it.each([true, false])("always says whether the other apps are signed out too (%s)", async (signOutApps) => {
    mockFetch(200, { ok: true, revoked_api_keys: 2, disconnected_ai_apps: 1 });
    expect(await changePassword("old", "new one", signOutApps)).toEqual({ revokedApiKeys: 2, disconnectedAiApps: 1 });
    expect(request()).toEqual({
      url: `${API_BASE_URL}/api/me/password`, method: "PUT",
      body: { current_password: "old", new_password: "new one", revoke_api_keys: signOutApps },
    });
  });

  it("keeps apart AI apps nobody could count and a server that leaves them alone", async () => {
    mockFetch(200, { ok: true, revoked_api_keys: 0, disconnected_ai_apps: null });
    expect(await changePassword("old", "new one", true)).toEqual({ revokedApiKeys: 0, disconnectedAiApps: null });
    mockFetch(200, { ok: true });
    expect(await changePassword("old", "new one", true)).toEqual({ revokedApiKeys: 0, disconnectedAiApps: 0 });
  });

  it("lists the API keys and the connected AI apps", async () => {
    mockFetch(200, { ok: true, keys: [{ id: "k1", last_used_at: null, expires_at: 5 }] });
    expect(await getApiKeys()).toEqual([{ id: "k1", last_used_at: null, expires_at: 5 }]);
    mockFetch(200, { ok: true, connections: [{ id: "g1", clientName: "Claude" }] });
    expect(await getAiConnections()).toEqual([{ id: "g1", clientName: "Claude" }]);
  });
});
