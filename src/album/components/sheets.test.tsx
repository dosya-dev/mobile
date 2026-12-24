import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { AddToAlbumSheet } from "./AddToAlbumSheet";
import { MembersSheet } from "./MembersSheet";
import { apiRequest } from "@/api";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockCan = { create_folders: true };
jest.mock("@/workspace/usePermissions", () => ({
  usePermissions: () => ({ can: (p: string) => (mockCan as Record<string, boolean>)[p] ?? false }),
}));
const mockApi = apiRequest as jest.Mock;

function renderWith(el: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}>{el}</QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCan.create_folders = true;
  mockApi.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/albums?")) return { ok: true, albums: [] };
    if (path.startsWith("/api/team")) return { ok: true, members: [{ user_id: "u_can", name: "Can", email: "can@example.com" }] };
    return { ok: true };
  });
});

describe("AddToAlbumSheet", () => {
  it("offers New album to a role that may create folders", async () => {
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1"]} onClose={() => {}} />);
    expect(await screen.findByTestId("add-to-album-new")).toBeTruthy();
  });

  it("hides New album from a role without create_folders", async () => {
    mockCan.create_folders = false;
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1"]} onClose={() => {}} />);
    await waitFor(() => expect(mockApi).toHaveBeenCalled());
    expect(screen.queryByTestId("add-to-album-new")).toBeNull();
    expect(screen.queryByTestId("add-to-album-title")).toBeNull();
    expect(await screen.findByText("There's no album you can add to yet.")).toBeTruthy();
  });

  it("with no albums, shows the empty state; New album opens the name field and Not now closes", async () => {
    const onClose = jest.fn();
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1", "f2", "f3"]} onClose={onClose} />);
    expect(await screen.findByText("No albums yet")).toBeTruthy();
    expect(screen.getByText("Make your first one and these 3 photos go straight in.")).toBeTruthy();
    fireEvent.press(screen.getByTestId("add-to-album-new"));
    expect(screen.getByTestId("add-to-album-title")).toBeTruthy();
    expect(screen.queryByTestId("add-to-album-empty")).toBeNull();
    fireEvent.press(screen.getByTestId("add-to-album-backdrop", { includeHiddenElements: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Not now closes the sheet", async () => {
    const onClose = jest.fn();
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1"]} onClose={onClose} />);
    expect(await screen.findByText("Make your first one and this photo goes straight in.")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Not now" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("lists albums without the empty state when there are some", async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums?")) return { ok: true, albums: [{ id: "a1", title: "Trip", count: 4, access: "owner", cover: null }] };
      return { ok: true };
    });
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1"]} onClose={() => {}} />);
    expect(await screen.findByTestId("add-to-album-a1")).toBeTruthy();
    expect(screen.queryByTestId("add-to-album-empty")).toBeNull();
  });

  it("shows the error state, not 'No albums yet', when the albums fail to load, and Try again reads again", async () => {
    let fail = true;
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/albums?")) {
        if (fail) throw new Error("offline");
        return { ok: true, albums: [] };
      }
      return { ok: true };
    });
    renderWith(<AddToAlbumSheet visible wsId="w1" fileIds={["f1"]} onClose={() => {}} />);
    expect(await screen.findByText("We couldn't load your albums")).toBeTruthy();
    expect(screen.queryByText("No albums yet")).toBeNull();
    fail = false;
    fireEvent.press(screen.getByTestId("add-to-album-error-retry"));
    expect(await screen.findByText("No albums yet")).toBeTruthy();
  });
});

describe("MembersSheet", () => {
  const open = () => renderWith(<MembersSheet visible wsId="w1" workspaceName="Acme" albumId="alb_1" ownerId="u_me" onClose={() => {}} members={[]} />);

  it("says nobody else is in the workspace when the roster is only the owner", async () => {
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/team")) return { ok: true, members: [{ user_id: "u_me", name: "Me", email: "me@example.com" }] };
      return { ok: true };
    });
    open();
    expect(await screen.findByTestId("album-members-empty")).toBeTruthy();
    expect(screen.getByText("Nobody else is in this workspace yet")).toBeTruthy();
  });

  it("shows an error card, not the empty one, when the roster fails, and Try again reads again", async () => {
    let fail = true;
    mockApi.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/team")) {
        if (fail) throw new Error("offline");
        return { ok: true, members: [{ user_id: "u_can", name: "Can", email: "can@example.com" }] };
      }
      return { ok: true };
    });
    open();
    expect(await screen.findByTestId("album-members-error")).toBeTruthy();
    expect(screen.queryByTestId("album-members-empty")).toBeNull();
    fail = false;
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("album-member-u_can")).toBeTruthy();
  });

  it("leaves the row of somebody it has no name for to the server, which knows who has left the workspace", async () => {
    renderWith(
      <MembersSheet
        visible wsId="w1" workspaceName="Acme" albumId="alb_1" ownerId="u_me" onClose={() => {}}
        members={[
          { principal_type: "user", principal_id: "u_can", role: "contributor" },
          { principal_type: "user", principal_id: "u_gone", role: "contributor" },
        ]}
      />,
    );
    expect(await screen.findByTestId("album-member-u_can")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByTestId("album-members-save")); });
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/members", expect.objectContaining({ method: "PUT" })));
    const put = mockApi.mock.calls.find((c) => c[0] === "/api/albums/alb_1/members")!;
    expect(put[1].body.members).toEqual(["u_can", "u_gone"].map((id) => ({ principal_type: "user", principal_id: id, role: "contributor" })));
  });
});
