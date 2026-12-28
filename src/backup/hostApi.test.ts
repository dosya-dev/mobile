const mockApiRequest = jest.fn();
jest.mock("@/api", () => ({
  ApiError: jest.requireActual("@/api/errors").ApiError,
  apiRequest: (...a: unknown[]) => mockApiRequest(...a),
}));

import { ApiError } from "@/api";
import { getHostStatus, createHostToken, revokeHostToken, HostUploadDisabledError, DEFAULT_HOST_MAX_BYTES, HOST_UPLOAD_BASE_URL } from "./hostApi";

beforeEach(() => mockApiRequest.mockReset());

describe("getHostStatus", () => {
  it("asks for one workspace and reads the answer", async () => {
    mockApiRequest.mockResolvedValueOnce({ enabled: true, max_bytes: 1_000, base_url: "https://api.dosya.dev/" });
    expect(await getHostStatus("w 1")).toEqual({ enabled: true, maxBytes: 1_000, baseUrl: HOST_UPLOAD_BASE_URL });
    expect(mockApiRequest).toHaveBeenCalledWith("/api/backup/host/status?workspace_id=w%201", {});
  });

  it("falls back to the default size, under what the edge refuses", async () => {
    mockApiRequest.mockResolvedValueOnce({ enabled: true });
    expect(await getHostStatus("w1")).toMatchObject({ enabled: true, maxBytes: DEFAULT_HOST_MAX_BYTES });
    expect(DEFAULT_HOST_MAX_BYTES).toBeLessThan(100_000_000);
  });

  it("is off for an address the extension may not upload to", async () => {
    mockApiRequest.mockResolvedValueOnce({ enabled: true, max_bytes: 1, base_url: "https://elsewhere.test" });
    expect(await getHostStatus("w1")).toMatchObject({ enabled: false, baseUrl: HOST_UPLOAD_BASE_URL });
  });

  it("reads a server without the route as off, and a failure as no answer", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("Not found", 404));
    expect((await getHostStatus("w1")).enabled).toBe(false);
    for (const status of [0, 401, 503]) {
      mockApiRequest.mockRejectedValueOnce(new ApiError("x", status));
      await expect(getHostStatus("w1")).rejects.toMatchObject({ status });
    }
  });
});

describe("the host token", () => {
  it("is minted for a workspace, with its end in ms", async () => {
    mockApiRequest.mockResolvedValueOnce({ token: "dht_1", expires_at: 1_900_000_000 });
    expect(await createHostToken("w1")).toEqual({ token: "dht_1", expiresAt: 1_900_000_000_000 });
    expect(mockApiRequest).toHaveBeenCalledWith("/api/backup/host/token", { method: "POST", body: { workspace_id: "w1" } });
  });

  it("tells a refused workspace from a failure and from an empty answer", async () => {
    mockApiRequest.mockRejectedValueOnce(new ApiError("off", 403, "host_disabled"));
    await expect(createHostToken("w1")).rejects.toBeInstanceOf(HostUploadDisabledError);
    mockApiRequest.mockRejectedValueOnce(new ApiError("Not a member", 403));
    await expect(createHostToken("w1")).rejects.toMatchObject({ status: 403 });
    mockApiRequest.mockResolvedValueOnce({});
    await expect(createHostToken("w1")).rejects.toThrow("no host token");
  });

  it("is revoked by itself where known, by workspace otherwise", async () => {
    mockApiRequest.mockResolvedValue({ ok: true });
    await revokeHostToken({ token: "dht_1" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/backup/host/token", { method: "DELETE", body: { token: "dht_1" } });
    await revokeHostToken({ workspaceId: "w1" });
    expect(mockApiRequest).toHaveBeenLastCalledWith("/api/backup/host/token", { method: "DELETE", body: { workspace_id: "w1" } });
    mockApiRequest.mockRejectedValueOnce(new ApiError("Not found", 404));
    await expect(revokeHostToken({ token: "x" })).resolves.toBeUndefined();
    mockApiRequest.mockRejectedValueOnce(new ApiError("down", 503));
    await expect(revokeHostToken({ token: "x" })).rejects.toMatchObject({ status: 503 });
  });
});
