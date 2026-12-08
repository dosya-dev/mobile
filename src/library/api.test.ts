const mockApiRequest = jest.fn(async () => ({ ok: true, months: [], next_cursor: null }));
jest.mock("@/api", () => ({ apiRequest: (...a: unknown[]) => mockApiRequest(...(a as [])) }));

import { listLibrary } from "./api";

describe("listLibrary", () => {
  afterEach(() => jest.restoreAllMocks());

  it("tells the server the device's UTC offset so months are grouped in local time", async () => {
    // Istanbul in September: UTC+3. getTimezoneOffset reports minutes WEST of
    // UTC, so the sign flips (Contract 4: minutes EAST of UTC).
    jest.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-180);
    await listLibrary({ workspaceId: "w1", kind: "photos" });
    const [path] = mockApiRequest.mock.calls[0] as unknown as [string];
    const qs = new URL(`https://x${path}`).searchParams;
    expect(qs.get("tz_offset")).toBe("180");
    expect(qs.get("workspace_id")).toBe("w1");
    expect(qs.get("kind")).toBe("photos");
  });

  it("sends a negative offset west of UTC", async () => {
    jest.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(240); // New York in September
    await listLibrary({ workspaceId: "w1", kind: "videos" });
    const [path] = mockApiRequest.mock.calls[mockApiRequest.mock.calls.length - 1] as unknown as [string];
    expect(new URL(`https://x${path}`).searchParams.get("tz_offset")).toBe("-240");
  });
});

describe("listLibrary scopes (Album)", () => {
  const qsOf = () => {
    const [path] = mockApiRequest.mock.calls[mockApiRequest.mock.calls.length - 1] as unknown as [string];
    return { path, qs: new URL(`https://x${path}`).searchParams };
  };

  it("omits archived and filter when unset (the server refuses empty values)", async () => {
    await listLibrary({ workspaceId: "w1", kind: "photos" });
    const { qs } = qsOf();
    expect(qs.has("archived")).toBe(false);
    expect(qs.has("filter")).toBe(false);
  });

  it("sends archived and filter when set", async () => {
    await listLibrary({ workspaceId: "w1", kind: "photos", scope: { archived: "exclude", filter: "favourites" } });
    const { path, qs } = qsOf();
    expect(path.startsWith("/api/library?")).toBe(true);
    expect(qs.get("archived")).toBe("exclude");
    expect(qs.get("filter")).toBe("favourites");
  });

  it("reads an album's items from the album route, without kind or q", async () => {
    await listLibrary({ workspaceId: "w1", kind: "photos", q: "x", cursor: "c1", scope: { albumId: "alb_1" } });
    const { path, qs } = qsOf();
    expect(path.startsWith("/api/albums/alb_1/items?")).toBe(true);
    expect(qs.get("workspace_id")).toBe("w1");
    expect(qs.get("cursor")).toBe("c1");
    expect(qs.has("kind")).toBe(false);
    expect(qs.has("q")).toBe(false);
  });
});
