import { Share } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { AlbumLinkSheet } from "./AlbumLinkSheet";
import { apiRequest } from "@/api";
import { toast } from "@/ui/toast";
import type { AlbumLink } from "../api";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock("@/share/hooks", () => ({
  useWorkspaceShareDefault: () => ({ data: null }),
  useIsFreePlan: () => false,
}));
const mockApi = apiRequest as jest.Mock;

const link = (over: Partial<AlbumLink> = {}): AlbumLink => ({
  id: "sl_1", token: "tok", url: "https://dosya.dev/s/tok", created_by: "u1", created_at: 1, live: true, revoked: false,
  expires_at: null, password_protected: false, max_downloads: null, lock_mode: "none", strip_metadata: true, title: null, message: null,
  comments_on: true, reactions_on: true, show_places: false, notify_owner: true,
  counts: { views: 3, downloads: 0, comments: 2, hearts: 1 },
  can: { edit: true, revoke: true, moderate: true, see_token: true }, ...over,
});

let links: AlbumLink[] = [];
function renderSheet() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={qc}><AlbumLinkSheet visible wsId="w1" albumId="alb_1" onClose={() => {}} /></QueryClientProvider>);
}

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  links = [];
  mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links };
    if (path === "/api/albums/alb_1/links" && init?.method === "POST") return { ok: true, link: link() };
    if (path.startsWith("/api/albums/alb_1/links/") && init?.method === "PATCH") return { ok: true, link: link() };
    return { ok: true };
  });
});

describe("AlbumLinkSheet", () => {
  it("with no link yet opens on the form: metadata removal on, places off and disabled", async () => {
    renderSheet();
    const strip = await screen.findByTestId("album-link-strip");
    expect(strip.props.value).toBe(true);
    const places = screen.getByTestId("album-link-places");
    expect(places.props.value).toBe(false);
    expect(places.props.disabled).toBe(true);
    expect(screen.getByLabelText("Show places").props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  });

  it("creates with strip_metadata on and places off by default", async () => {
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-submit"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links", expect.objectContaining({ method: "POST" })));
    const body = mockApi.mock.calls.find((c) => c[0] === "/api/albums/alb_1/links")![1].body;
    expect(body).toEqual(expect.objectContaining({
      workspace_id: "w1", strip_metadata: true, show_places: false, comments_on: true, reactions_on: true, notify_owner: true, lock_mode: "none",
    }));
    expect(body.password).toBeUndefined();
  });

  it("Show places opens once metadata removal is off, and turning removal back on clears it", async () => {
    renderSheet();
    fireEvent.press(await screen.findByLabelText("Remove photo metadata"));
    expect(screen.getByTestId("album-link-places").props.disabled).toBe(false);
    fireEvent.press(screen.getByLabelText("Show places"));
    expect(screen.getByTestId("album-link-places").props.value).toBe(true);
    fireEvent.press(screen.getByLabelText("Remove photo metadata"));
    expect(screen.getByTestId("album-link-places").props.value).toBe(false);
    expect(screen.getByTestId("album-link-places").props.disabled).toBe(true);
    fireEvent.press(screen.getByLabelText("Remove photo metadata"));
    fireEvent.press(screen.getByLabelText("Show places"));
    fireEvent.press(screen.getByTestId("album-link-submit"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links", expect.objectContaining({
      body: expect.objectContaining({ strip_metadata: false, show_places: true }),
    })));
  });

  it("the system share sheet gets the link's URL; Copy writes it to the clipboard", async () => {
    links = [link()];
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as never);
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-share"));
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: "https://dosya.dev/s/tok" }));
    fireEvent.press(screen.getByTestId("album-link-copy"));
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith("https://dosya.dev/s/tok"));
    expect(toast).toHaveBeenCalledWith("Link copied", "copied");
  });

  it("a link without a URL (not the caller's to hand out) has no copy or share", async () => {
    links = [link({ token: null, url: null })];
    renderSheet();
    await screen.findByTestId("album-link-sl_1");
    expect(screen.queryByTestId("album-link-share")).toBeNull();
    expect(screen.queryByTestId("album-link-copy")).toBeNull();
  });

  it("Revoke asks Are you sure? and then calls the share revoke route", async () => {
    links = [link()];
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-revoke"));
    expect(await screen.findByText("Are you sure?")).toBeTruthy();
    expect(mockApi).not.toHaveBeenCalledWith("/api/shares/sl_1/revoke", expect.anything());
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/shares/sl_1/revoke", { method: "POST" }));
  });

  it("Revoke's Are you sure? says the link is turned off for good", async () => {
    links = [link()];
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-revoke"));
    expect(await screen.findByText("You are turning this link off for good. People who open it will see that it no longer works.")).toBeTruthy();
  });

  it("shows Edit, Revoke, Copy and Share only where the link's can block allows them", async () => {
    links = [link({ can: { edit: true, revoke: false, moderate: true, see_token: false } })];
    renderSheet();
    expect(await screen.findByTestId("album-link-edit")).toBeTruthy();
    expect(screen.queryByTestId("album-link-revoke")).toBeNull();
    expect(screen.queryByTestId("album-link-copy")).toBeNull();
    expect(screen.queryByTestId("album-link-share")).toBeNull();
  });

  it("editing sends only what changed", async () => {
    links = [link()];
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-edit"));
    fireEvent.press(screen.getByLabelText("Hearts"));
    fireEvent.press(screen.getByTestId("album-link-submit"));
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/albums/alb_1/links/sl_1", { method: "PATCH", body: { workspace_id: "w1", reactions_on: false } }));
  });

  it("the 20-link cap says so", async () => {
    const { ApiError } = jest.requireActual("@/api/errors");
    mockApi.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [] };
      if (init?.method === "POST") throw new ApiError("This album has reached its limit of 20 links.", 409);
      return { ok: true };
    });
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-submit"));
    expect(await screen.findByText("This album has reached its limit of 20 links.")).toBeTruthy();
  });
});
