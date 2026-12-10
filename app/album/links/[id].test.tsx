import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import LinkActivityScreen from "./[id]";
import { apiRequest } from "@/api";
import { finishSheetDismissal } from "@/ui/sheetTesting";

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
}));
let mockParams: Record<string, string> = { id: "alb_1" };
let mockLinksOn = true;
jest.mock("@/album/useAlbumEnabled", () => ({
  useAlbumWorkspace: () => ({ wsId: "w1", workspace: { id: "w1", name: "Acme" } }),
  useAlbumLinksEnabled: () => mockLinksOn,
}));
jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

let access = "owner";
const link = { id: "sl_1", token: null, url: null, created_by: "u1", created_at: 1, live: true, revoked: false, expires_at: null,
  password_protected: false, max_downloads: null, lock_mode: "none", strip_metadata: true, title: null, message: null,
  comments_on: true, reactions_on: true, show_places: false, notify_owner: true, counts: { views: 4, downloads: 0, comments: 2, hearts: 1 },
  can: { edit: true, revoke: true, moderate: true, see_token: false } };
const READ_ONLY = { edit: false, revoke: false, moderate: false, see_token: false };
/** The link as the server sends it to this caller: an owner or editor (with create_share_links) moderates. */
const linkFor = () => ({ ...link, can: access === "owner" || access === "editor" ? link.can : READ_ONLY });
// The server pages newest first; the screen shows them oldest first.
const comments = () => [
  { id: "c1", file_id: "f1", body: "<b>Nice</b> https://x.example", created_at: 100, deleted: false,
    author: { kind: "visitor", visitor_id: "v1", name: "Anna", email: access === "viewer" ? null : "anna@example.com", blocked: false, dosya_user: true } },
  { id: "c2", file_id: null, body: "Thanks!", created_at: 200, deleted: false, author: { kind: "member", user_id: "u1", name: "Firat" } },
];

function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><LinkActivityScreen /></QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  access = "owner";
  mockLinksOn = true;
  mockParams = { id: "alb_1" };
  mockApi.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/albums/alb_1?")) {
      return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access, members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
    }
    if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [linkFor()] };
    if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) return { ok: true, comments: comments().reverse(), older_cursor: null };
    return { ok: true };
  });
});

describe("Link activity", () => {
  it("lists every photo's comments with marks; the body is plain text, never markup or a link", async () => {
    renderScreen();
    const body = await screen.findByTestId("link-comment-body-c1");
    expect(body.props.children).toBe("<b>Nice</b> https://x.example");
    expect(body.type).toBe("Text");
    expect(screen.getByText("dosya user")).toBeTruthy();
    expect(screen.getByText("Album owner")).toBeTruthy();
    expect(screen.getByText("4 views · 2 comments · 1 heart")).toBeTruthy();
    expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments?workspace_id=w1&file_id=any");
  });

  it("no comments yet: the compact empty state with a line of help", async () => {
    const base = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) return { ok: true, comments: [], older_cursor: null };
      return base(path, ...rest);
    });
    renderScreen();
    expect(await screen.findByTestId("link-activity-no-comments")).toBeTruthy();
    expect(screen.getByText("No comments yet")).toBeTruthy();
    expect(screen.getByText("When people comment on the shared album, their comments show up here.")).toBeTruthy();
  });

  it("failed comments show the error state, not \"No comments yet\", and Try again re-reads", async () => {
    const base = mockApi.getMockImplementation()!;
    let fail = true;
    mockApi.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?") && fail) throw new Error("boom");
      return base(path, ...rest);
    });
    renderScreen();
    expect(await screen.findByTestId("link-activity-comments-error")).toBeTruthy();
    expect(screen.queryByText("No comments yet")).toBeNull();
    fail = false;
    fireEvent.press(screen.getByTestId("link-activity-comments-error-retry"));
    expect(await screen.findByTestId("link-comment-body-c1")).toBeTruthy();
  });

  it("an album never shared by link says so", async () => {
    const base = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [] };
      return base(path, ...rest);
    });
    renderScreen();
    expect(await screen.findByTestId("link-activity-empty")).toBeTruthy();
    expect(screen.getByText("No links yet")).toBeTruthy();
  });

  it("a failed read shows the error state and Try again reads both again", async () => {
    const base = mockApi.getMockImplementation()!;
    let fail = true;
    mockApi.mockImplementation(async (path: string, ...rest: unknown[]) => {
      if (path.startsWith("/api/albums/alb_1/links?") && fail) throw new Error("boom");
      return base(path, ...rest);
    });
    renderScreen();
    expect(await screen.findByTestId("link-activity-error")).toBeTruthy();
    fail = false;
    fireEvent.press(screen.getByTestId("link-activity-error-retry"));
    expect(await screen.findByTestId("link-comment-body-c1")).toBeTruthy();
  });

  it("with album links switched off: a calm note, no retry", async () => {
    mockLinksOn = false;
    renderScreen();
    expect(await screen.findByTestId("link-activity-off")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("opens on the link a notification names (?link=)", async () => {
    mockParams = { id: "alb_1", link: "sl_2" };
    const other = { ...link, id: "sl_2", live: false, created_at: 0 };
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) {
        return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access, members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      }
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [link, other] };
      return { ok: true, comments: [], older_cursor: null };
    });
    renderScreen();
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_2/comments?workspace_id=w1&file_id=any"));
    expect(mockApi).not.toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments?workspace_id=w1&file_id=any");
  });

  it("the owner sees a visitor's email and the reply box", async () => {
    renderScreen();
    expect(await screen.findByText("anna@example.com")).toBeTruthy();
    expect(screen.getByTestId("link-activity-reply")).toBeTruthy();
  });

  it("without can.moderate (a viewer, or an editor without create_share_links) there is no reply or actions", async () => {
    access = "viewer";
    renderScreen();
    await screen.findByTestId("link-comment-body-c1");
    expect(screen.queryByText("anna@example.com")).toBeNull();
    expect(screen.queryByTestId("link-activity-reply")).toBeNull();
    expect(screen.queryByTestId("link-comment-more-c1")).toBeNull();
  });

  it("the bottom box replies on the album's thread", async () => {
    renderScreen();
    expect((await screen.findByTestId("link-activity-reply-target")).props.children).toBe("Reply to the whole album");
    fireEvent.changeText(await screen.findByTestId("link-activity-reply"), "  Glad you like it  ");
    fireEvent.press(screen.getByTestId("link-activity-send"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments", { method: "POST", body: { workspace_id: "w1", body: "Glad you like it" } }));
  });

  it("Reply from a photo comment's menu posts that comment's file_id; cancelling goes back to the album thread", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("link-comment-more-c1"));
    fireEvent.press((await screen.findAllByLabelText("Reply")).at(-1)!);
    finishSheetDismissal();
    expect((await screen.findByTestId("link-activity-reply-target")).props.children).toBe("Replying to Anna");
    fireEvent.changeText(screen.getByTestId("link-activity-reply"), "Thank you");
    fireEvent.press(screen.getByTestId("link-activity-send"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments", { method: "POST", body: { workspace_id: "w1", file_id: "f1", body: "Thank you" } }));
    await waitFor(() => expect(screen.getByTestId("link-activity-reply-target").props.children).toBe("Reply to the whole album"));

    fireEvent.press(screen.getByTestId("link-comment-more-c1"));
    fireEvent.press((await screen.findAllByLabelText("Reply")).at(-1)!);
    finishSheetDismissal();
    fireEvent.press(await screen.findByTestId("link-activity-reply-cancel"));
    expect(screen.getByTestId("link-activity-reply-target").props.children).toBe("Reply to the whole album");
  });

  it("lists the loaded window oldest first and pages older comments with the before cursor", async () => {
    const c0 = { id: "c0", file_id: null, body: "First!", created_at: 50, deleted: false, author: { kind: "member", user_id: "u1", name: "Firat" } };
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access, members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [linkFor()] };
      if (path.includes("before=")) return { ok: true, comments: [c0], older_cursor: null };
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) return { ok: true, comments: comments().reverse(), older_cursor: "100:c1" };
      return { ok: true };
    });
    renderScreen();
    await screen.findByTestId("link-comment-body-c1");
    const ids = () => screen.getAllByTestId(/^link-comment-body-/).map((e) => e.props.testID);
    expect(ids()).toEqual(["link-comment-body-c1", "link-comment-body-c2"]);
    fireEvent.press(screen.getByTestId("link-activity-load-older"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments?workspace_id=w1&file_id=any&before=100%3Ac1"));
    await waitFor(() => expect(ids()).toEqual(["link-comment-body-c0", "link-comment-body-c1", "link-comment-body-c2"]));
    expect(screen.queryByTestId("link-activity-load-older")).toBeNull();
  });

  it("the comment menu button is labelled More options; link chips are buttons, not tabs", async () => {
    const other = { ...link, id: "sl_2", live: false, created_at: 0 };
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access, members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [link, other] };
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) return { ok: true, comments: comments().reverse(), older_cursor: null };
      return { ok: true, comments: [], older_cursor: null };
    });
    renderScreen();
    expect((await screen.findByTestId("link-comment-more-c1")).props.accessibilityLabel).toBe("More options");
    expect(screen.getByTestId("link-chip-sl_1").props.accessibilityRole).toBe("button");
  });

  it("Delete comment says what happens", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("link-comment-more-c1"));
    fireEvent.press(await screen.findByLabelText("Delete comment"));
    finishSheetDismissal();
    expect(await screen.findByText("You are deleting this comment. Nobody will see it again.")).toBeTruthy();
  });

  it("offers no Unblock for a visitor blocked only through the owner's account block", async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access, members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [link] };
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) {
        const [c] = comments();
        return { ok: true, comments: [{ ...c, author: { ...c.author, blocked: true, blocked_via: "account" } }], older_cursor: null };
      }
      return { ok: true };
    });
    renderScreen();
    expect(await screen.findByText("Blocked")).toBeTruthy();
    fireEvent.press(screen.getByTestId("link-comment-more-c1"));
    expect(await screen.findByLabelText("Delete comment")).toBeTruthy();
    expect(screen.queryByLabelText("Unblock visitor")).toBeNull();
    expect(screen.queryByLabelText("Block visitor")).toBeNull();
  });

  it("Delete comment asks first, then calls the delete route", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("link-comment-more-c1"));
    fireEvent.press(await screen.findByLabelText("Delete comment"));
    finishSheetDismissal();
    fireEvent.press(await screen.findByTestId("confirm"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/comments/c1?workspace_id=w1", { method: "DELETE", body: { workspace_id: "w1" } }));
  });

  it("Block visitor explains what happens, then posts the block", async () => {
    renderScreen();
    fireEvent.press(await screen.findByTestId("link-comment-more-c1"));
    fireEvent.press(await screen.findByLabelText("Block visitor"));
    finishSheetDismissal();
    expect(await screen.findByText("Their comments are hidden from everyone else. They aren't told.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/visitors/v1/block?workspace_id=w1", { method: "POST", body: { workspace_id: "w1" } }));
  });

  it("Unblock visitor deletes the block", async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access: "editor", members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [link] };
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) {
        const [c] = comments();
        return { ok: true, comments: [{ ...c, author: { ...c.author, blocked: true, blocked_via: "link" } }], older_cursor: null };
      }
      return { ok: true };
    });
    renderScreen();
    expect(await screen.findByText("Blocked")).toBeTruthy();
    fireEvent.press(screen.getByTestId("link-comment-more-c1"));
    fireEvent.press(await screen.findByLabelText("Unblock visitor"));
    finishSheetDismissal();
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1/visitors/v1/block?workspace_id=w1", { method: "DELETE", body: { workspace_id: "w1" } }));
  });

  it("a revoked link stays readable but takes no reply", async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums/alb_1?")) return { ok: true, album: { id: "alb_1", created_by: "u1", title: "Kaş" }, access: "owner", members: [], home_folder: { id: "d1", state: "ok", can_upload: true, reason: null } };
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [{ ...link, live: false, revoked: true, can: READ_ONLY }] };
      if (path.startsWith("/api/albums/alb_1/links/sl_1/comments?")) return { ok: true, comments: comments().reverse(), older_cursor: null };
      return { ok: true };
    });
    renderScreen();
    await screen.findByTestId("link-comment-body-c1");
    expect(screen.queryByTestId("link-activity-reply")).toBeNull();
    expect(screen.queryByTestId("link-comment-more-c1")).toBeNull();
  });
});
