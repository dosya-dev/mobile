// Two people, or a phone and a browser, sharing the same album: a save changes
// only what this sheet changed, a newer list is shown while nothing was
// changed here, and a list that arrives late never takes a tick away.
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, apiRequest } from "@/api";
import { toast } from "@/ui/toast";
import { albumKey, useAlbum } from "../hooks";
import { MembersSheet } from "./MembersSheet";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

/** What the checks read of a rendered element. */
interface Rendered { props: { className?: string; disabled?: boolean; accessibilityState?: { disabled?: boolean } }; parent: Rendered | null }

type Role = "viewer" | "contributor" | "editor";
const person = (id: string, role: Role = "contributor") => ({ principal_type: "user" as const, principal_id: id, role });
const everyone = (role: Role = "viewer") => ({ principal_type: "workspace" as const, principal_id: "w1", role });
const colleague = (id: string) => ({ user_id: id, name: id, email: `${id}@example.com` });

/** What the server has now. A read that is held answers when the test lets it. */
let stored: unknown[] = [];
let team: string[] = [];
let holdAlbum: Promise<void> | null = null;
let holdTeam: Promise<void> | null = null;
let holdSave: Promise<void> | null = null;
let failAlbum = false;
let failTeam = false;
let failSave = false;
/** What the server answers the next save with, when it does not take it. */
let refusal: Error | null = null;
let saved: unknown[] = [];
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

let qc: QueryClient;
let setOpen: (o: boolean) => void = () => {};

/** The album screen in small: it fills the sheet from its own query and keeps it mounted, as app/album/[id].tsx does. */
function AlbumScreen() {
  const album = useAlbum("w1", "alb_1");
  const [visible, setVisible] = useState(false);
  setOpen = setVisible;
  return album.data ? (
    <MembersSheet
      visible={visible} wsId="w1" workspaceName="Acme" albumId="alb_1" ownerId="u_me"
      members={album.data.members} onClose={() => setVisible(false)}
    />
  ) : null;
}

beforeEach(() => {
  jest.clearAllMocks();
  stored = [person("bea"), person("can")];
  team = ["u_me", "bea", "can", "dee"];
  holdAlbum = null; holdTeam = null; holdSave = null; failAlbum = false; failTeam = false; failSave = false; refusal = null; saved = [];
  // The app's own staleTime: opening the sheet must ask again although the screen's copy counts as fresh.
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
  mockApi.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (path.startsWith("/api/team")) {
      const now = team.map(colleague); const fail = failTeam;
      await holdTeam;
      if (fail) throw new Error("offline");
      return { ok: true, members: now };
    }
    if (init?.method === "PUT") {
      const no = refusal;
      refusal = null;
      await holdSave;
      if (no) throw no;
      if (failSave) throw new Error("offline");
      return { ok: true, members: saved };
    }
    const now = stored; const fail = failAlbum;
    await holdAlbum;
    if (fail) throw new Error("offline");
    return {
      ok: true, access: "owner", members: now, home_folder: { id: "fo", state: "ok", can_upload: true, reason: null },
      album: { id: "alb_1", created_by: "u_me", title: "Summer", description: null, cover_file_id: null, home_folder_id: "fo", sort_mode: "taken_desc", created_at: 1, updated_at: 1 },
    };
  });
});

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
afterEach(async () => { await flush(); qc.clear(); });

async function mount() {
  render(<QueryClientProvider client={qc}><AlbumScreen /></QueryClientProvider>);
  await flush();
}
const openSheet = async () => { act(() => setOpen(true)); await flush(); };
const closeSheet = async () => { act(() => setOpen(false)); await flush(); };
const isTicked = (id: string) => screen.getByTestId(`album-member-${id}`).props.accessibilityState.checked as boolean;
const tick = async (id: string) => { fireEvent.press(screen.getByTestId(`album-member-${id}`)); await flush(); };
const everyoneOn = () => screen.getByTestId("album-members-everyone").props.value as boolean;
const setEveryone = async (on: boolean) => { fireEvent(screen.getByTestId("album-members-everyone"), "valueChange", on); await flush(); };
const save = async () => { fireEvent.press(screen.getByTestId("album-members-save")); await flush(); };
/** The screen reads the album again: pulling down, or any album write. */
const refetch = async () => { await act(async () => { await qc.refetchQueries({ queryKey: albumKey("w1", "alb_1") }); }); await flush(); };
const puts = () => mockApi.mock.calls.filter((c) => c[1]?.method === "PUT").map((c) => c[1].body as { workspace_id: string; members: unknown[]; base?: unknown[] });
const reads = () => mockApi.mock.calls.filter((c) => String(c[0]).startsWith("/api/albums/alb_1?")).length;

describe("Album MembersSheet next to another window", () => {
  it("sends the list it started from with a save, so the server knows what was changed here", async () => {
    stored = [{ ...person("bea", "editor"), album_id: "alb_1", added_by: "u_me", added_at: 5 }, everyone("contributor")];
    await mount();
    await openSheet();
    await tick("can");
    await save();
    expect(puts()).toEqual([{
      workspace_id: "w1",
      members: [person("bea", "editor"), person("can"), everyone("contributor")],
      base: [person("bea", "editor"), everyone("contributor")],
    }]);
  });

  it("asks for the list again when it opens and shows it: somebody removed elsewhere is not ticked and not sent", async () => {
    await mount();
    expect(reads()).toBe(1);
    stored = [person("can", "editor")]; // another window removed Bea and changed Can's role
    await openSheet();
    expect(reads()).toBe(2);
    expect(isTicked("bea")).toBe(false);
    expect(isTicked("can")).toBe(true);
    await tick("dee");
    await save();
    expect(puts()[0].members).toEqual([person("can", "editor"), person("dee")]);
    expect(puts()[0].base).toEqual([person("can", "editor")]);
  });

  it("a newer list that arrives after a change takes no tick away, and the save names the list that was on screen", async () => {
    await mount();
    const late = gate();
    holdAlbum = late.p;
    stored = [person("can", "editor"), person("dee"), everyone()];
    await openSheet();
    await tick("bea"); // unticked before the answer is in
    late.open();
    await flush();
    await refetch();
    expect(isTicked("bea")).toBe(false);
    expect(isTicked("dee")).toBe(false);
    expect(everyoneOn()).toBe(false);
    await save();
    // Can, Dee and everyone read as untouched next to the base, so the server keeps what it has for them.
    expect(puts()[0].members).toEqual([person("can")]);
    expect(puts()[0].base).toEqual([person("bea"), person("can")]);
  });

  it("the switch for everyone stays as it was set here, and an untouched one keeps the role it had on screen", async () => {
    await mount();
    await openSheet();
    await setEveryone(true);
    stored = [person("can")];
    await refetch();
    expect(everyoneOn()).toBe(true);
    expect(isTicked("bea")).toBe(true);
    await save();
    expect(puts()[0]).toEqual({ workspace_id: "w1", members: [person("bea"), person("can"), everyone()], base: [person("bea"), person("can")] });

    stored = [everyone("contributor")];
    await openSheet();
    await tick("dee");
    stored = [everyone("editor")];
    await refetch();
    await save();
    expect(puts()[1]).toEqual({ workspace_id: "w1", members: [person("dee"), everyone("contributor")], base: [everyone("contributor")] });
  });

  it("starts over at the next opening, from the newest list", async () => {
    await mount();
    await openSheet();
    await tick("bea");
    await closeSheet();
    stored = [person("bea"), person("dee")];
    await openSheet();
    expect(isTicked("bea")).toBe(true);
    expect(isTicked("can")).toBe(false);
    expect(isTicked("dee")).toBe(true);
  });

  it("opens with the saved list at once, before the album has been read again", async () => {
    await mount();
    await openSheet();
    await tick("bea");
    saved = [person("can"), person("dee", "editor")]; // the merged list the server stored
    failAlbum = true; // no answer from here on: only what the save said is known
    await save();
    expect(screen.queryByTestId("album-members-sheet")).toBeNull();
    await openSheet();
    expect(isTicked("bea")).toBe(false);
    expect(isTicked("can")).toBe(true);
    expect(isTicked("dee")).toBe(true);
  });

  it("works from the list it has when asking again fails, and the album behind it stays", async () => {
    await mount();
    failAlbum = true;
    await openSheet();
    expect(qc.getQueryState(albumKey("w1", "alb_1"))?.status).toBe("success");
    await tick("dee");
    await save();
    expect(puts()[0]).toMatchObject({ members: [person("bea"), person("can"), person("dee")], base: [person("bea"), person("can")] });
  });

  it("keeps the ticks and the list they were made on when a save fails, so a second try sends the same", async () => {
    await mount();
    await openSheet();
    await tick("bea");
    failSave = true;
    await save();
    expect(toast).toHaveBeenCalledWith("offline", "error");
    expect(isTicked("bea")).toBe(false);
    stored = [person("can", "editor")];
    await refetch();
    failSave = false;
    await save();
    expect(puts()).toHaveLength(2);
    expect(puts()[1]).toEqual(puts()[0]);
  });

  it("takes no change while a save is running, so no tick is lost when the sheet closes, and takes them again when it failed", async () => {
    await mount();
    await openSheet();
    await tick("bea");
    const answer = gate();
    holdSave = answer.p;
    await save();
    await tick("dee");
    await setEveryone(true);
    expect(isTicked("dee")).toBe(false);
    expect(everyoneOn()).toBe(false);
    failSave = true;
    answer.open();
    await flush();
    await tick("dee");
    await setEveryone(true);
    failSave = false;
    await save();
    expect(puts().map((p) => p.members)).toEqual([[person("can")], [person("can"), person("dee"), everyone()]]);
    expect(screen.queryByTestId("album-members-sheet")).toBeNull();
  });

  it("takes off nobody but the people unticked here, also when it does not know their names", async () => {
    // The Team screen read the names a moment ago, before Eve joined and was added in another window.
    qc.setQueryData(["team", "w1"], { members: team.map(colleague) });
    await mount();
    team = [...team.filter((id) => id !== "can"), "eve"]; // Can has left the workspace meanwhile
    const all = [person("bea"), person("can"), person("eve")];
    stored = all;
    const late = gate();
    holdTeam = late.p;
    await openSheet();
    await save();
    expect(puts()[0]).toMatchObject({ members: all, base: all });

    await openSheet();
    late.open();
    await flush();
    expect(isTicked("eve")).toBe(true);
    await save();
    // Who has left is the server's to know: it drops that row, and it alone.
    expect(puts()[1]).toMatchObject({ members: all, base: all });
  });

  it("Save without a change keeps somebody who joined after the names were read", async () => {
    await mount();
    await openSheet();
    stored = [person("bea"), person("can"), person("eve", "editor")];
    await refetch(); // the album was read again, the names were not
    await save();
    expect(puts()[0]).toMatchObject({ members: stored, base: stored });
  });

  it("somebody unticked and ticked again keeps the role they had: this sheet does not show it", async () => {
    stored = [person("bea", "editor"), person("can", "viewer")];
    await mount();
    await openSheet();
    for (const id of ["bea", "can", "dee"]) await tick(id);
    for (const id of ["bea", "can"]) await tick(id);
    await save();
    expect(puts()[0]).toMatchObject({ members: [person("dee"), person("bea", "editor"), person("can", "viewer")], base: stored });
  });

  it("the owner is never sent, also when an older list still has them", async () => {
    stored = [person("u_me"), person("bea")];
    await mount();
    await openSheet();
    await save();
    expect(puts()[0]).toMatchObject({ members: [person("bea")], base: stored });
  });

  it("while a save runs every control is off and says so, and all of them are back when it failed", async () => {
    await mount();
    await openSheet();
    const controls = () => [screen.getByTestId("album-members-everyone"), ...["bea", "can", "dee"].flatMap((id) => screen.getAllByLabelText(id))];
    // iOS takes the switch's own `disabled` and announces it; everything else says it in its state.
    const isOff = (e: Rendered) => (e.props.accessibilityState?.disabled ?? e.props.disabled) === true;
    /** Dimmed itself, or part of something that is. */
    const isDim = (e: Rendered | null): boolean => !!e && (!!e.props.className?.includes("opacity-60") || isDim(e.parent));
    expect(controls()).toHaveLength(7); // the switch, and a row and a box for each person
    expect(controls().filter((c) => isOff(c) || isDim(c))).toHaveLength(0);
    const answer = gate();
    holdSave = answer.p;
    failSave = true;
    await save();
    expect(controls().filter((c) => !isOff(c) || !isDim(c)).map((c) => c.props.testID ?? c.props.accessibilityLabel)).toEqual([]);
    expect(screen.getByTestId("album-members-save").props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    answer.open();
    await flush();
    expect(controls().filter((c) => isOff(c) || isDim(c))).toHaveLength(0);
    expect(screen.getByTestId("album-members-save").props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  });

  describe("after the server refused the list", () => {
    const FULL = "This album is shared with as many people as it can be (100). Remove someone to add another.";
    const GONE = "Someone on this list is no longer in this workspace. We took them off. Try again.";
    const tooMany = () => new ApiError("At most 100 members", 400, "too_many_members", undefined, { ok: false });
    const notThere = (...ids: string[]) => new ApiError("Not a member of this workspace", 400, "not_in_workspace", undefined, { ok: false, user_ids: ids });

    it("an album another window filled up: says so and goes on from the list as it is now, with what was changed here", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      await tick("bea");
      stored = [person("bea", "editor"), person("can", "editor"), everyone("contributor")];
      refusal = tooMany();
      await save();
      expect(toast).toHaveBeenLastCalledWith(FULL, "error");
      expect(["bea", "can", "dee"].map(isTicked)).toEqual([false, true, true]);
      expect(everyoneOn()).toBe(true);
      await save();
      expect(puts()[1]).toMatchObject({ members: [person("can", "editor"), person("dee"), everyone("contributor")], base: stored });
      expect(screen.queryByTestId("album-members-sheet")).toBeNull();
    });

    it("somebody ticked here has left: says so, takes them off, and the next try works", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      await setEveryone(true);
      team = team.filter((id) => id !== "dee");
      refusal = notThere("dee");
      await save();
      expect(toast).toHaveBeenLastCalledWith(GONE, "error");
      expect(screen.queryByTestId("album-member-dee")).toBeNull(); // the names were read again
      expect(everyoneOn()).toBe(true);
      await save();
      expect(puts()[1]).toMatchObject({ members: [person("bea"), person("can"), everyone()], base: [person("bea"), person("can")] });
    });

    it("goes on with what it has when the album cannot be read again", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      failAlbum = true;
      refusal = notThere("dee");
      await save();
      await tick("bea");
      await save();
      expect(puts()[1]).toMatchObject({ members: [person("can")], base: [person("bea"), person("can")] });
    });

    it("a sheet closed and opened again before the answer shows the list as it is now", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      const answer = gate();
      holdSave = answer.p;
      refusal = notThere("dee");
      await save();
      await closeSheet();
      stored = [person("can", "editor"), person("dee")]; // Dee is back, and was added in another window
      await openSheet();
      answer.open();
      await flush();
      expect(["bea", "can", "dee"].map(isTicked)).toEqual([false, true, true]);
      await save();
      expect(puts()[1]).toMatchObject({ members: stored, base: stored });
    });

    it("an answer that comes after the sheet was closed changes nothing at the next opening, nor at the one after", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      const late = gate();
      holdAlbum = late.p;
      refusal = tooMany();
      await save();
      await closeSheet();
      holdAlbum = null;
      stored = [person("bea"), person("dee", "editor")]; // another window took Can off and added Dee
      await openSheet();
      await tick("bea");
      const ticks = () => ["bea", "can", "dee"].map(isTicked);
      expect(ticks()).toEqual([false, false, true]);
      late.open(); // the list from before that
      await flush();
      expect(ticks()).toEqual([false, false, true]);

      await closeSheet();
      failAlbum = true;
      await openSheet();
      expect(ticks()).toEqual([true, false, true]);
    });

    it("any other failure says what it is and reads nothing again: the same save can go out as it is", async () => {
      await mount();
      await openSheet();
      await tick("dee");
      const before = reads();
      refusal = new ApiError("Too many requests", 429);
      await save();
      expect(toast).toHaveBeenLastCalledWith("Too many requests", "error");
      expect(reads()).toBe(before);
      expect(isTicked("dee")).toBe(true);
    });
  });

  it("the names it has are still there to tick when reading them again fails", async () => {
    await mount();
    await openSheet();
    await closeSheet();
    failTeam = true;
    await openSheet();
    expect(screen.queryByTestId("album-members-error")).toBeNull();
    await tick("dee");
    await save();
    expect(puts()[0].members).toEqual([person("bea"), person("can"), person("dee")]);
  });
});
