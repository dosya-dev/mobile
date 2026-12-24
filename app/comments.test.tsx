import { act, render, screen, fireEvent, waitFor } from "@testing-library/react-native";
import { Keyboard, StyleSheet } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CommentsScreen from "./comments";
import { listComments, postComment, editComment, deleteComment } from "@/comments/api";

let mockParams: Record<string, string> = {};
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@/comments/api", () => ({
  MAX_COMMENT_LENGTH: 5000,
  listComments: jest.fn(),
  postComment: jest.fn(),
  editComment: jest.fn(),
  deleteComment: jest.fn(),
}));
const mockRecord = { data: { workspace_id: "w1" } as { workspace_id: string } | undefined, isError: false };
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1" }, { id: "w2" }] }), useFile: (id: string) => (id ? mockRecord : { isError: false }) }));

const mockRole = { id: "role_member" as string | null, name: "Member" as string | null };
const mockRoleElsewhere = { id: "role_member" };
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: (ws: string | null) => ({ userId: "u1", roleId: ws === "w2" ? mockRoleElsewhere.id : ws ? mockRole.id : null, roleName: mockRole.name, can: () => true }),
}));

const mockList = listComments as jest.MockedFunction<typeof listComments>;
const mockPost = postComment as jest.MockedFunction<typeof postComment>;
const mockEdit = editComment as jest.MockedFunction<typeof editComment>;
const mockDelete = deleteComment as jest.MockedFunction<typeof deleteComment>;

const now = Math.floor(Date.now() / 1000);

function c(over: Record<string, unknown> = {}) {
  return {
    id: "c1", file_id: "f1", folder_id: null, workspace_id: "w1",
    user_id: "u1", parent_id: null, body: "hello", is_edited: 0,
    created_at: now, updated_at: now,
    user_name: "Ada", user_email: "a@b.c", user_avatar: null,
    ...over,
  } as any;
}

function renderScreen() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CommentsScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { fileId: "f1", name: "report.pdf" };
  Object.assign(mockRecord, { data: { workspace_id: "w1" }, isError: false });
  mockRoleElsewhere.id = "role_member";
  Object.assign(mockRole, { id: "role_member", name: "Member" });
  mockList.mockResolvedValue([c()]);
  mockPost.mockResolvedValue(c({ id: "c2" }));
  mockEdit.mockResolvedValue(undefined);
  mockDelete.mockResolvedValue(undefined);
});

describe("CommentsScreen", () => {
  it("keeps the composer above the keyboard on Android and iOS alike", async () => {
    const listeners: Record<string, (e: { endCoordinates: { height: number } }) => void> = {};
    const spy = jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, fn: (e: { endCoordinates: { height: number } }) => void) => {
      listeners[name] = fn;
      return { remove: () => {} };
    }) as never);
    renderScreen();
    const lift = () => StyleSheet.flatten(screen.getByTestId("comments-body").props.style).paddingBottom;
    expect(lift()).toBe(0);
    act(() => (listeners.keyboardDidShow ?? listeners.keyboardWillShow)({ endCoordinates: { height: 300 } }));
    expect(lift()).toBeGreaterThan(0);
    act(() => (listeners.keyboardDidHide ?? listeners.keyboardWillHide)({ endCoordinates: { height: 0 } }));
    expect(lift()).toBe(0);
    spy.mockRestore();
  });

  it("renders the thread", async () => {
    mockList.mockResolvedValue([c({ id: "c1" }), c({ id: "c2", user_id: "u2", user_name: "Grace" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    expect(screen.getByTestId("comment-c2")).toBeTruthy();
  });

  it("invites the first comment instead of showing a blank screen", async () => {
    mockList.mockResolvedValue([]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comments-empty")).toBeTruthy());
  });

  it("distinguishes a failed load from an empty thread", async () => {
    mockList.mockRejectedValue(new Error("offline"));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comments-error")).toBeTruthy());
    expect(screen.queryByTestId("comments-empty")).toBeNull();
    expect(screen.getByTestId("comments-retry")).toBeTruthy();
  });

  it("posts a comment and clears the composer", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.changeText(screen.getByTestId("comments-input"), "nice work");
    fireEvent.press(screen.getByTestId("comments-send"));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", fileId: "f1", body: "nice work" }),
    ));
    await waitFor(() => expect(screen.getByTestId("comments-input").props.value).toBe(""));
  });

  it("keeps the typed text when the post fails", async () => {
    mockPost.mockRejectedValue(new Error("offline"));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.changeText(screen.getByTestId("comments-input"), "do not lose me");
    fireEvent.press(screen.getByTestId("comments-send"));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    // Losing a typed message to a dropped connection is the worst thing this
    // screen could do.
    expect(screen.getByTestId("comments-input").props.value).toBe("do not lose me");
  });

  it("sends parent_id after tapping reply", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.press(screen.getByTestId("comment-c1-reply"));
    expect(screen.getByTestId("comments-reply-strip")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("comments-input"), "agreed");
    fireEvent.press(screen.getByTestId("comments-send"));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: "c1" }),
    ));
  });

  it("drops the reply target after cancelling it", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.press(screen.getByTestId("comment-c1-reply"));
    fireEvent.press(screen.getByTestId("comments-reply-cancel"));
    expect(screen.queryByTestId("comments-reply-strip")).toBeNull();
    fireEvent.changeText(screen.getByTestId("comments-input"), "standalone");
    fireEvent.press(screen.getByTestId("comments-send"));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
      expect.not.objectContaining({ parentId: "c1" }),
    ));
  });

  it("shows a quoted parent on a reply", async () => {
    mockList.mockResolvedValue([
      c({ id: "p", user_name: "Grace", user_id: "u2", body: "the original" }),
      c({ id: "r", parent_id: "p" }),
    ]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-r-quote")).toBeTruthy());
  });

  it("edits own comment", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.press(screen.getByTestId("comment-c1-edit"));
    fireEvent.changeText(screen.getByTestId("comments-edit-input"), "reworded");
    fireEvent.press(screen.getByTestId("comments-edit-save"));
    await waitFor(() => expect(mockEdit).toHaveBeenCalledWith("c1", "reworded"));
  });

  it("offers no edit on someone else's comment", async () => {
    mockList.mockResolvedValue([c({ id: "c9", user_id: "u2", user_name: "Grace" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c9")).toBeTruthy());
    expect(screen.queryByTestId("comment-c9-edit")).toBeNull();
  });

  it("offers no delete on someone else's comment to a member", async () => {
    mockList.mockResolvedValue([c({ id: "c9", user_id: "u2", user_name: "Grace" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c9")).toBeTruthy());
    expect(screen.queryByTestId("comment-c9-delete")).toBeNull();
  });

  it("offers none to a role of the workspace's own that is called Admin", async () => {
    Object.assign(mockRole, { id: "role_c4f1", name: "Admin" });
    mockList.mockResolvedValue([c({ id: "c9", user_id: "u2", user_name: "Grace" }), c({ id: "c1" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c9")).toBeTruthy());
    expect(screen.queryByTestId("comment-c9-delete")).toBeNull();
    // Its own comments stay its own.
    expect(screen.getByTestId("comment-c1-delete")).toBeTruthy();
  });

  it("lets an admin delete someone else's comment, after confirming", async () => {
    // The built-in role, whatever the workspace shows as its name.
    Object.assign(mockRole, { id: "role_admin", name: "Moderation" });
    mockList.mockResolvedValue([c({ id: "c9", user_id: "u2", user_name: "Grace" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c9")).toBeTruthy());
    fireEvent.press(screen.getByTestId("comment-c9-delete"));
    // Deleting a comment takes its replies with it, so it asks first - the same
    // rule the rest of this app follows for anything irreversible.
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("c9"));
  });

  // A notification opens the comments of a file of any workspace.
  describe("on a file of a workspace that is not the open one", () => {
    const THEIRS = "comment-c1-delete";
    it.each([["the screen before names it", true], ["the file's record names it", false]])("reads and judges by that workspace: %s", async (_how, named) => {
      if (named) mockParams = { ...mockParams, workspaceId: "w2" };
      else mockRecord.data = { workspace_id: "w2" };
      mockRoleElsewhere.id = "role_admin";
      mockList.mockResolvedValue([c({ user_id: "u2", workspace_id: "w2" })]);
      renderScreen();
      await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
      expect(mockList).toHaveBeenCalledWith("w2", "f1");
      expect(screen.getByTestId(THEIRS)).toBeTruthy();
    });

    it("an admin of the open workspace gets no Delete there", async () => {
      mockRole.id = "role_admin";
      mockRecord.data = { workspace_id: "w2" };
      mockList.mockResolvedValue([c({ user_id: "u2", workspace_id: "w2" })]);
      renderScreen();
      await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
      expect(screen.queryByTestId(THEIRS)).toBeNull();
    });

    it("waits for the record, and does not call that a failure", () => {
      mockRecord.data = undefined;
      renderScreen();
      expect(screen.queryByTestId("comments-error")).toBeNull();
      expect(mockList).not.toHaveBeenCalled();
    });

    it("asks in the open workspace, as before, when the record does not load", async () => {
      Object.assign(mockRecord, { data: undefined, isError: true });
      renderScreen();
      await waitFor(() => expect(mockList).toHaveBeenCalledWith("w1", "f1"));
    });
  });

  it("does not delete when the confirmation is dismissed", async () => {
    Object.assign(mockRole, { id: "role_admin", name: "Admin" });
    mockList.mockResolvedValue([c({ id: "c9", user_id: "u2", user_name: "Grace" })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c9")).toBeTruthy());
    fireEvent.press(screen.getByTestId("comment-c9-delete"));
    fireEvent.press(screen.getByText("Cancel"));
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("marks an edited comment as edited", async () => {
    mockList.mockResolvedValue([c({ is_edited: 1 })]);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1-edited")).toBeTruthy());
  });

  it("refuses to send an over-long body", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
    fireEvent.changeText(screen.getByTestId("comments-input"), "x".repeat(5001));
    expect(screen.getByTestId("comments-counter")).toBeTruthy();
    fireEvent.press(screen.getByTestId("comments-send"));
    expect(mockPost).not.toHaveBeenCalled();
  });
});
