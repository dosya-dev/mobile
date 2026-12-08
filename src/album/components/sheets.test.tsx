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
  });
});

describe("MembersSheet", () => {
  it("drops a stored member who is not in the loaded roster before saving", async () => {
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
    expect(put[1].body.members).toEqual([{ principal_type: "user", principal_id: "u_can", role: "contributor" }]);
  });
});
