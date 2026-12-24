// Who wrote a comment, as the thread shows it. An account can have an empty
// name, and the server sends no address to a reader whose role may not see the
// team, so the author line has to hold with neither.
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CommentsScreen from "./comments";
import { listComments, type CommentRow } from "@/comments/api";

jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ fileId: "f1", name: "report.pdf" }),
}));
jest.mock("@/comments/api", () => ({
  MAX_COMMENT_LENGTH: 5000,
  listComments: jest.fn(),
  postComment: jest.fn(),
  editComment: jest.fn(),
  deleteComment: jest.fn(),
}));
jest.mock("@/files/hooks", () => ({
  useWorkspaces: () => ({ data: [{ id: "w1" }] }),
  useFile: () => ({ data: { workspace_id: "w1" }, isError: false }),
}));
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: () => ({ userId: "u1", roleName: "Reviewer", roleId: "role_reviewer", can: () => true }),
}));

const now = Math.floor(Date.now() / 1000);

/** The thread over one comment by somebody else. */
async function show(author: Pick<CommentRow, "user_name" | "user_email">) {
  const row: CommentRow = {
    id: "c1", file_id: "f1", folder_id: null, workspace_id: "w1", user_id: "u2", parent_id: null,
    body: "Looks good", is_edited: 0, created_at: now, updated_at: now, user_avatar: null, ...author,
  };
  (listComments as jest.MockedFunction<typeof listComments>).mockResolvedValue([row]);
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } },
  });
  render(<QueryClientProvider client={qc}><CommentsScreen /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByTestId("comment-c1")).toBeTruthy());
}

describe("the author of a comment", () => {
  it.each(["ana@example.test", null])("is their name, with the address %s", async (user_email) => {
    await show({ user_name: "Ana", user_email });
    expect(screen.getByText(/^Ana · /)).toBeTruthy();
  });

  it.each([
    ["their address, for a reader who may see it", "ana@example.test", /^ana@example\.test · /],
    ['"Unknown", for a reader who may not', null, /^Unknown · /],
  ])("is, when the name is empty, %s", async (_what, user_email, line) => {
    await show({ user_name: "", user_email });
    expect(screen.getByText(line)).toBeTruthy();
    // The menu and the question before blocking hold without a name as well.
    fireEvent.press(screen.getByTestId("comment-c1-more"));
    expect(screen.queryAllByText(/null|undefined/)).toEqual([]);
  });
});
