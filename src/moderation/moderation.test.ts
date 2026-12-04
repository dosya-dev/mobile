jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("@/api", () => ({ apiRequest: jest.fn() }));

import { router } from "expo-router";
import { apiRequest } from "@/api";
import { inviteTokenOf } from "./inviteToken";
import { openReport, reportParams } from "./openReport";
import { blockPerson, submitReport, unblockPerson, REPORT_REASONS, REPORT_REASON_LABEL } from "./api";

const api = apiRequest as jest.Mock;

describe("inviteTokenOf", () => {
  it("reads the token from a team invite row", () => {
    expect(inviteTokenOf({ type: "team_invite_received", link_path: "/invite/tok_abc" })).toBe("tok_abc");
  });
  it("ignores other notification types and other paths", () => {
    expect(inviteTokenOf({ type: "share_received", link_path: "/invite/tok_abc" })).toBeNull();
    expect(inviteTokenOf({ type: "team_invite_received", link_path: "/teams" })).toBeNull();
    expect(inviteTokenOf({ type: "team_invite_received", link_path: null })).toBeNull();
  });
});

describe("openReport", () => {
  it("drops empty fields and caps the name", () => {
    expect(reportParams({ type: "comment", id: "c1", workspaceId: null, reportedUserId: "u1", name: "x".repeat(400) }))
      .toEqual({ type: "comment", id: "c1", userId: "u1", name: "x".repeat(300) });
  });
  it("pushes the report route", () => {
    openReport({ type: "file", id: "f1", workspaceId: "w1" });
    expect(router.push).toHaveBeenCalledWith({ pathname: "/report", params: { type: "file", id: "f1", workspaceId: "w1" } });
  });
});

describe("moderation api", () => {
  beforeEach(() => api.mockReset());
  it("has a label for every reason", () => {
    for (const r of REPORT_REASONS) expect(REPORT_REASON_LABEL[r]).toMatch(/^moderation\.label\.reason/);
  });
  it("posts a report", async () => {
    api.mockResolvedValue({ ok: true, reference: "R-1" });
    await expect(submitReport({ target_type: "share", target_id: "l1", reason: "spam" })).resolves.toEqual({ reference: "R-1" });
    expect(api).toHaveBeenCalledWith("/api/reports", { method: "POST", body: { target_type: "share", target_id: "l1", reason: "spam" } });
  });
  it("blocks by user id or invite token, and unblocks", async () => {
    api.mockResolvedValue({ ok: true });
    await blockPerson({ user_id: "u1" });
    await blockPerson({ invite_token: "tok" });
    await unblockPerson("u1");
    expect(api.mock.calls).toEqual([
      ["/api/me/blocks", { method: "POST", body: { user_id: "u1" } }],
      ["/api/me/blocks", { method: "POST", body: { invite_token: "tok" } }],
      ["/api/me/blocks/u1", { method: "DELETE" }],
    ]);
  });
});
