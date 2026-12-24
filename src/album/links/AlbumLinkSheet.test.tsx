import { Share } from "react-native";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { AlbumLinkSheet } from "./AlbumLinkSheet";
import { apiRequest } from "@/api";
import { toast } from "@/ui/toast";
import type { AlbumLink } from "../api";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("expo-clipboard", () => ({ setStringAsync: jest.fn(async () => true) }));
let mockDefaultDays: number | null = null;
let mockFreePlan = false;
jest.mock("@/share/hooks", () => ({
  useWorkspaceShareDefault: () => ({ data: mockDefaultDays }),
  useIsFreePlan: () => mockFreePlan,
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
  const sheet = () => <QueryClientProvider client={qc}><AlbumLinkSheet visible wsId="w1" albumId="alb_1" onClose={() => {}} /></QueryClientProvider>;
  const view = render(sheet());
  return {
    /** The sheet stays open while the workspace's default changes under it. */
    defaultBecomes: (days: number | null) => { mockDefaultDays = days; view.rerender(sheet()); },
    /** The same for the links themselves: somebody changed one on another device. */
    linksBecome: async (next: AlbumLink[]) => { links = next; await act(async () => { await qc.invalidateQueries(); }); },
  };
}

const DAY = 86_400;
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** What the server reads: a key without a value is not in the JSON. */
const sent = (method: "POST" | "PATCH") => mockApi.mock.calls
  .filter(([, init]) => init?.method === method)
  .map(([, init]) => JSON.parse(JSON.stringify(init.body)) as Record<string, unknown>);
const offered = (key: string) => screen.queryByTestId(`expiry-${key}`) !== null;
const selected = (key: string) => screen.getByTestId(`expiry-${key}`).props.accessibilityState.selected as boolean;

afterEach(async () => {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
});

beforeEach(() => {
  jest.clearAllMocks();
  links = [];
  mockDefaultDays = null;
  mockFreePlan = false;
  mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
    if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links };
    if (path === "/api/albums/alb_1/links" && init?.method === "POST") return { ok: true, link: link() };
    if (path.startsWith("/api/albums/alb_1/links/") && init?.method === "PATCH") return { ok: true, link: link() };
    if (path === "/api/me") return { ok: true, user: { id: "u1" } };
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

  describe("when the link ends", () => {
    it("only the choice Never makes a link without an end", async () => {
      renderSheet();
      fireEvent.press(await screen.findByTestId("expiry-never"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("POST")).toHaveLength(1));
      expect(sent("POST")[0].expires_at).toBeNull();
    });

    it("a chosen length ends that long from now", async () => {
      renderSheet();
      fireEvent.press(await screen.findByTestId("expiry-30d"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("POST")).toHaveLength(1));
      expect(Math.abs((sent("POST")[0].expires_at as number) - (nowSeconds() + 30 * DAY))).toBeLessThan(60);
    });

    it("the workspace's own default is chosen and sent", async () => {
      mockDefaultDays = 365;
      renderSheet();
      await screen.findByTestId("expiry-ws-365");
      expect(selected("ws-365")).toBe(true);
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("POST")).toHaveLength(1));
      expect(Math.abs((sent("POST")[0].expires_at as number) - (nowSeconds() + 365 * DAY))).toBeLessThan(60);
    });

    it.each([
      ["a shorter one", 30],
      ["another one of its own", 45],
      ["none, or it could not be read again", null],
    ])("a default that is gone from the row names no end, so the server applies its own: now %s", async (_what, next) => {
      mockDefaultDays = 365;
      const sheet = renderSheet();
      await screen.findByTestId("expiry-ws-365");
      sheet.defaultBecomes(next);
      expect(offered("ws-365")).toBe(false);
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("POST")).toHaveLength(1));
      expect(sent("POST")[0]).not.toHaveProperty("expires_at");
    });

    it("a length picked by hand stays when the default changes", async () => {
      mockDefaultDays = 365;
      const sheet = renderSheet();
      fireEvent.press(await screen.findByTestId("expiry-24h"));
      sheet.defaultBecomes(30);
      expect(selected("24h")).toBe(true);
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("POST")).toHaveLength(1));
      expect(Math.abs((sent("POST")[0].expires_at as number) - (nowSeconds() + DAY))).toBeLessThan(60);
    });

    it("a change of something else keeps an end that was moved on another device", async () => {
      links = [link({ expires_at: nowSeconds() + 40 * DAY })];
      const sheet = renderSheet();
      fireEvent.press(await screen.findByTestId("album-link-edit"));
      expect(selected("current")).toBe(true);
      await sheet.linksBecome([link({ expires_at: nowSeconds() + 7 * DAY })]);
      await waitFor(() => expect(offered("current")).toBe(false));
      fireEvent.press(screen.getByLabelText("Hearts"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
      expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", reactions_on: false });
    });

    it("and one that was set there, while this form still says Never", async () => {
      links = [link()];
      const sheet = renderSheet();
      fireEvent.press(await screen.findByTestId("album-link-edit"));
      expect(selected("never")).toBe(true);
      await sheet.linksBecome([link({ expires_at: nowSeconds() + 40 * DAY })]);
      await screen.findByTestId("expiry-current");
      fireEvent.press(screen.getByLabelText("Hearts"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
      expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", reactions_on: false });
    });

    it("and saving without any change sends nothing", async () => {
      links = [link({ expires_at: nowSeconds() + 40 * DAY })];
      const sheet = renderSheet();
      fireEvent.press(await screen.findByTestId("album-link-edit"));
      await sheet.linksBecome([link({ expires_at: nowSeconds() + 7 * DAY })]);
      await waitFor(() => expect(offered("current")).toBe(false));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await screen.findByTestId("album-link-sl_1");
      expect(sent("PATCH")).toEqual([]);
    });

    it("an existing link becomes endless only by choosing Never", async () => {
      links = [link({ expires_at: nowSeconds() + 40 * DAY })];
      renderSheet();
      fireEvent.press(await screen.findByTestId("album-link-edit"));
      fireEvent.press(screen.getByTestId("expiry-never"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
      expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", expires_at: null });
    });

    // What was picked is not always what the link got: the server also counts the
    // workspace's longest expiry and the plan of whoever made the link.
    it("each card shows when the link really ends", async () => {
      links = [link({ id: "sl_ends", expires_at: new Date(2027, 0, 9, 15).getTime() / 1000 }), link({ id: "sl_stays" })];
      renderSheet();
      await screen.findByTestId("album-link-sl_ends");
      const end = (id: string) => within(screen.getByTestId(`album-link-${id}`)).getByTestId("album-link-end");
      expect(end("sl_ends")).toHaveTextContent("Expires Jan 9, 2027");
      expect(end("sl_stays")).toHaveTextContent("Expires Never");
    });

    describe("on the Free plan, where the server ends a link after 7 days", () => {
      const HINT = "Free plan links last up to 7 days.";
      const locked = () => ["1h", "24h", "7d", "30d", "90d", "never"]
        .filter((key) => screen.getByTestId(`expiry-${key}`).props.accessibilityState.disabled);

      it("a new link offers nothing longer, and says why", async () => {
        mockFreePlan = true;
        mockDefaultDays = 30;
        renderSheet();
        await screen.findByTestId("album-link-form");
        expect(selected("7d")).toBe(true);
        expect(locked()).toEqual(["30d", "90d", "never"]);
        expect(screen.getByText(HINT)).toBeTruthy();
        fireEvent.press(screen.getByTestId("expiry-90d"));
        fireEvent.press(screen.getByTestId("album-link-submit"));
        await waitFor(() => expect(sent("POST")).toHaveLength(1));
        expect(Math.abs((sent("POST")[0].expires_at as number) - (nowSeconds() + 7 * DAY))).toBeLessThan(60);
      });

      it("neither does a link of one's own", async () => {
        mockFreePlan = true;
        links = [link({ expires_at: nowSeconds() + 3 * DAY })];
        renderSheet();
        fireEvent.press(await screen.findByTestId("album-link-edit"));
        await waitFor(() => expect(locked()).toEqual(["30d", "90d", "never"]));
        expect(screen.getByText(HINT)).toBeTruthy();
        fireEvent.press(screen.getByTestId("expiry-never"));
        fireEvent.press(screen.getByTestId("expiry-7d"));
        fireEvent.press(screen.getByTestId("album-link-submit"));
        await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
        expect(Math.abs((sent("PATCH")[0].expires_at as number) - (nowSeconds() + 7 * DAY))).toBeLessThan(60);
      });

      it("a link of one's own that lasts longer keeps its end when something else changes", async () => {
        mockFreePlan = true;
        links = [link()];
        renderSheet();
        fireEvent.press(await screen.findByTestId("album-link-edit"));
        await waitFor(() => expect(locked()).toEqual(["30d", "90d", "never"]));
        expect(selected("never")).toBe(true);
        fireEvent.press(screen.getByLabelText("Hearts"));
        fireEvent.press(screen.getByTestId("album-link-submit"));
        await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
        expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", reactions_on: false });
      });

      // The server goes by the plan of whoever made the link.
      it("a link somebody else made has no lock", async () => {
        mockFreePlan = true;
        links = [link({ created_by: "u_owner", expires_at: nowSeconds() + 3 * DAY })];
        renderSheet();
        fireEvent.press(await screen.findByTestId("album-link-edit"));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(locked()).toEqual([]);
        expect(screen.queryByText(HINT)).toBeNull();
      });

      it("a paid plan has no lock", async () => {
        links = [link()];
        renderSheet();
        fireEvent.press(await screen.findByTestId("album-link-edit"));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(locked()).toEqual([]);
        expect(screen.queryByText(HINT)).toBeNull();
      });
    });

    it("a link that has ended keeps its end when something else changes", async () => {
      links = [link({ live: false, expires_at: nowSeconds() - DAY })];
      renderSheet();
      fireEvent.press(await screen.findByTestId("album-link-edit"));
      fireEvent.press(screen.getByLabelText("Hearts"));
      fireEvent.press(screen.getByTestId("album-link-submit"));
      await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
      expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", reactions_on: false });
    });
  });

  it("a change of something else keeps a password that was set on another device meanwhile", async () => {
    links = [link()];
    const sheet = renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-edit"));
    await sheet.linksBecome([link({ password_protected: true, expires_at: nowSeconds() + 40 * DAY })]);
    // The chip of the new end: the form has got the changed link.
    await screen.findByTestId("expiry-current");
    fireEvent.press(screen.getByLabelText("Hearts"));
    fireEvent.press(screen.getByTestId("album-link-submit"));
    await waitFor(() => expect(sent("PATCH")).toHaveLength(1));
    expect(sent("PATCH")[0]).toEqual({ workspace_id: "w1", reactions_on: false });
  });

  it("the 20-link cap says so", async () => {
    const { ApiError } = jest.requireActual("@/api/errors");
    mockApi.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith("/api/albums/alb_1/links?")) return { ok: true, links: [] };
      if (init?.method === "POST") throw new ApiError("This album has reached its limit of 20 links.", 409);
      if (path === "/api/me") return { ok: true, user: { id: "u1" } };
      return { ok: true };
    });
    renderSheet();
    fireEvent.press(await screen.findByTestId("album-link-submit"));
    expect(await screen.findByText("This album has reached its limit of 20 links.")).toBeTruthy();
  });
});
