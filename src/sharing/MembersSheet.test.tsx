import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiRequest } from "@/api";
import { toast } from "@/ui/toast";
import { MembersSheet, type ShareMember } from "./MembersSheet";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

const roles = [
  { value: "viewer" as const, label: "Can listen" },
  { value: "contributor" as const, label: "Can add songs" },
  { value: "editor" as const, label: "Can edit" },
];

function show(members: ShareMember[], onSave = jest.fn().mockResolvedValue(undefined), onClose = jest.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  render(
    <QueryClientProvider client={qc}>
      <MembersSheet
        visible wsId="w1" workspaceName="Acme" ownerId="u_me" members={members} roles={roles}
        title="Share “Road trip”" footnote="Songs someone can’t open in Files stay hidden for them."
        countLabel={(n) => `${n} can listen`} onSave={onSave} onClose={onClose}
      />
    </QueryClientProvider>,
  );
  return { onSave, onClose };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/team")) return { ok: true, members: [
      { user_id: "u_me", name: "Me", email: "me@x.com" },
      { user_id: "u_ann", name: "Ann", email: "ann@x.com" },
      { user_id: "u_bob", name: "Bob", email: "bob@x.com" },
    ] };
    return { ok: true };
  });
});
afterEach(async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); });

describe("generic MembersSheet", () => {
  it("music share saves principal list with roles", async () => {
    const { onSave, onClose } = show([{ principal_type: "user", principal_id: "u_ann", role: "viewer" }]);
    expect(screen.getByText("Share “Road trip”")).toBeTruthy();
    expect(screen.getByText("Songs someone can’t open in Files stay hidden for them.")).toBeTruthy();
    fireEvent.press(await screen.findByTestId("members-role-u_ann-editor"));
    fireEvent.changeText(screen.getByTestId("members-search"), "bo");
    fireEvent.press(await screen.findByTestId("members-add-u_bob"));
    fireEvent(screen.getByTestId("members-everyone"), "valueChange", true);
    fireEvent.press(screen.getByTestId("members-save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith([
      { principal_type: "user", principal_id: "u_ann", role: "editor" },
      { principal_type: "user", principal_id: "u_bob", role: "contributor" },
      { principal_type: "workspace", principal_id: "w1", role: "viewer" },
    ]);
  });

  it("shows how many people can listen and keeps a stored workspace role", async () => {
    const { onSave } = show([{ principal_type: "workspace", principal_id: "w1", role: "contributor" }]);
    await waitFor(() => expect(screen.getByTestId("members-count").props.children).toBe("3 can listen"));
    fireEvent.press(screen.getByTestId("members-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ principal_type: "workspace", principal_id: "w1", role: "contributor" }]));
  });

  it("drops a stored person who left the workspace and removes a person on request", async () => {
    const { onSave } = show([
      { principal_type: "user", principal_id: "u_ann", role: "viewer" },
      { principal_type: "user", principal_id: "u_gone", role: "viewer" },
      { principal_type: "user", principal_id: "u_bob", role: "viewer" },
    ]);
    fireEvent.press(await screen.findByTestId("members-remove-u_bob"));
    fireEvent.press(screen.getByTestId("members-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ principal_type: "user", principal_id: "u_ann", role: "viewer" }]));
  });

  it("stays open and shows the error when the save fails", async () => {
    const { onClose } = show([], jest.fn().mockRejectedValue(new Error("nope")));
    fireEvent.press(await screen.findByTestId("members-save"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("nope", "error"));
    expect(onClose).not.toHaveBeenCalled();
  });
});
