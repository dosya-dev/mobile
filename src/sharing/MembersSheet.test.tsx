import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, apiRequest } from "@/api";
import { toast } from "@/ui/toast";
import { MembersSheet, type ShareMember } from "./MembersSheet";

jest.mock("@/api", () => ({ ...jest.requireActual("@/api"), apiRequest: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
const mockApi = apiRequest as jest.Mock;

/** What the checks read of a rendered element. */
interface Rendered { props: { className?: string; disabled?: boolean; accessibilityState?: { disabled?: boolean } }; parent: Rendered | null }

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
        countLabel={(n) => `${n} can listen`} full="music.description.sharingFull" onReread={async () => undefined} onSave={onSave} onClose={onClose}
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
    // The list, and the one it was made on: the difference is what was changed here.
    expect(onSave).toHaveBeenCalledWith([
      { principal_type: "user", principal_id: "u_ann", role: "editor" },
      { principal_type: "user", principal_id: "u_bob", role: "contributor" },
      { principal_type: "workspace", principal_id: "w1", role: "viewer" },
    ], [{ principal_type: "user", principal_id: "u_ann", role: "viewer" }]);
  });

  it("shows how many people can listen and keeps a stored workspace role", async () => {
    const { onSave } = show([{ principal_type: "workspace", principal_id: "w1", role: "contributor" }]);
    await waitFor(() => expect(screen.getByTestId("members-count").props.children).toBe("3 can listen"));
    fireEvent.press(screen.getByTestId("members-save"));
    const stored = [{ principal_type: "workspace", principal_id: "w1", role: "contributor" }];
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(stored, stored));
  });

  it("removes a person on request, and nobody else: also not somebody it has no name for", async () => {
    const { onSave } = show([
      { principal_type: "user", principal_id: "u_ann", role: "viewer" },
      { principal_type: "user", principal_id: "u_gone", role: "viewer" },
      { principal_type: "user", principal_id: "u_bob", role: "viewer" },
    ]);
    fireEvent.press(await screen.findByTestId("members-remove-u_bob"));
    fireEvent.press(screen.getByTestId("members-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      ["u_ann", "u_gone"].map((id) => ({ principal_type: "user", principal_id: id, role: "viewer" })),
      ["u_ann", "u_gone", "u_bob"].map((id) => ({ principal_type: "user", principal_id: id, role: "viewer" })),
    ));
  });

  it("stays open and shows the error when the save fails", async () => {
    const { onClose } = show([], jest.fn().mockRejectedValue(new Error("nope")));
    fireEvent.press(await screen.findByTestId("members-save"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("nope", "error"));
    expect(onClose).not.toHaveBeenCalled();
  });
});

// The caller reads the list again while the sheet is open: another window saved.
describe("generic MembersSheet next to another window", () => {
  const person = (id: string, role: ShareMember["role"] = "viewer"): ShareMember => ({ principal_type: "user", principal_id: id, role });
  const everyone = (role: ShareMember["role"] = "viewer"): ShareMember => ({ principal_type: "workspace", principal_id: "w1", role });
  const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
  const onSave = jest.fn();
  /** What the caller reads when the sheet asks for the list again. */
  const onReread = jest.fn();
  let arrive: (members: ShareMember[]) => void = () => {};
  let setOpen: (o: boolean) => void = () => {};
  let qc: QueryClient;
  function Host({ stored }: { stored: ShareMember[] }) {
    const [members, setMembers] = useState(stored);
    const [visible, setVisible] = useState(true);
    arrive = setMembers; setOpen = setVisible;
    return (
      <MembersSheet
        visible={visible} wsId="w1" workspaceName="Acme" ownerId="u_me" members={members} roles={roles} title="Share"
        full="music.description.sharingFull" onReread={onReread} onSave={onSave} onClose={() => setVisible(false)}
      />
    );
  }
  async function mount(stored: ShareMember[]) {
    render(<QueryClientProvider client={qc}><Host stored={stored} /></QueryClientProvider>);
    await flush();
  }
  const roleOf = (id: string) => roles.find((r) => screen.queryByTestId(`members-role-${id}-${r.value}`)?.props.accessibilityState.checked)?.value;
  const press = async (testID: string) => { fireEvent.press(screen.getByTestId(testID)); await flush(); };
  const add = async (id: string) => { fireEvent.changeText(screen.getByTestId("members-search"), id.slice(2)); await press(`members-add-${id}`); };
  const names = (ids: string[]) => ids.map((id) => ({ user_id: id, name: id, email: `${id}@x.com` }));

  beforeEach(() => {
    onSave.mockResolvedValue(undefined);
    onReread.mockResolvedValue(undefined);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  });
  afterEach(() => qc.clear());

  it("a newer list is shown while nothing was changed here, and what is being typed stays", async () => {
    await mount([person("u_ann")]);
    fireEvent.changeText(screen.getByTestId("members-search"), "an");
    act(() => arrive([person("u_bob", "editor")]));
    expect(roleOf("u_ann")).toBeUndefined();
    expect(roleOf("u_bob")).toBe("editor");
    expect(screen.getByTestId("members-search").props.value).toBe("an");
    await press("members-add-u_ann");
    await press("members-save");
    expect(onSave).toHaveBeenCalledWith([person("u_bob", "editor"), person("u_ann", "contributor")], [person("u_bob", "editor")]);
  });

  it("a newer list that arrives after a change overwrites nothing, and the save names the list that was on screen", async () => {
    await mount([person("u_ann"), everyone("contributor")]);
    await press("members-role-u_ann-editor");
    act(() => arrive([person("u_bob")]));
    expect(roleOf("u_ann")).toBe("editor");
    expect(roleOf("u_bob")).toBeUndefined();
    expect(screen.getByTestId("members-everyone").props.value).toBe(true);
    await press("members-save");
    // Everyone was not touched here: it goes back with the role it had.
    expect(onSave).toHaveBeenCalledWith([person("u_ann", "editor"), everyone("contributor")], [person("u_ann"), everyone("contributor")]);
  });

  it("takes no change while a save is running, so nothing is lost when the sheet closes, and takes them again when it failed", async () => {
    await mount([person("u_ann")]);
    fireEvent.changeText(screen.getByTestId("members-search"), "bo");
    let fail!: (e: Error) => void;
    onSave.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    await press("members-save");
    await press("members-add-u_bob");
    await press("members-role-u_ann-editor");
    fireEvent(screen.getByTestId("members-everyone"), "valueChange", true);
    await press("members-remove-u_ann");
    expect(roleOf("u_bob")).toBeUndefined();
    expect(screen.getByTestId("members-search").props.value).toBe("bo");
    expect(roleOf("u_ann")).toBe("viewer");
    expect(screen.getByTestId("members-everyone").props.value).toBe(false);
    await act(async () => { fail(new Error("offline")); });
    await press("members-add-u_bob");
    await press("members-role-u_ann-editor");
    await press("members-save");
    expect(onSave.mock.calls.map((c) => c[0])).toEqual([[person("u_ann")], [person("u_ann", "editor"), person("u_bob", "contributor")]]);
    expect(screen.queryByTestId("members-sheet")).toBeNull();
  });

  it("starts over at the next opening", async () => {
    await mount([person("u_ann")]);
    await press("members-remove-u_ann");
    fireEvent.changeText(screen.getByTestId("members-search"), "bo");
    act(() => setOpen(false));
    act(() => setOpen(true));
    expect(roleOf("u_ann")).toBe("viewer");
    expect(screen.getByTestId("members-search").props.value).toBe("");
  });

  it("takes off nobody but the people removed here, also when it does not know their names", async () => {
    qc.setQueryData(["team", "w1"], { members: names(["u_me", "u_ann"]) });
    let answer!: (v: unknown) => void;
    mockApi.mockImplementation(() => new Promise((r) => { answer = r; }));
    const all = [person("u_ann"), person("u_eve")]; // Eve joined a moment ago, and was added in another window
    await mount(all);
    await press("members-save");
    expect(onSave).toHaveBeenLastCalledWith(all, all);
    act(() => setOpen(true));
    await act(async () => { answer({ ok: true, members: names(["u_me", "u_eve"]) }); }); // and Ann has left
    await flush();
    expect(screen.queryByTestId("members-person-u_ann")).toBeNull(); // nobody to give a role to any more
    await press("members-save");
    // Who has left is the server's to know: it drops that row, and it alone.
    expect(onSave).toHaveBeenLastCalledWith(all, all);
  });

  it("Done without a change keeps somebody who joined after the names were read", async () => {
    await mount([person("u_ann")]);
    const all = [person("u_ann"), person("u_eve", "editor")];
    act(() => arrive(all)); // the list was read again, the names were not
    await press("members-save");
    expect(onSave).toHaveBeenCalledWith(all, all);
  });

  it("the owner is never sent, also when an older list still has them", async () => {
    const all = [person("u_me"), person("u_ann")];
    await mount(all);
    await press("members-save");
    expect(onSave).toHaveBeenCalledWith([person("u_ann")], all);
  });

  it("while a save runs every control is off and says so, and all of them are back when it failed", async () => {
    await mount([person("u_ann")]);
    fireEvent.changeText(screen.getByTestId("members-search"), "bo");
    const controls = () => ["members-everyone", "members-add-u_bob", "members-remove-u_ann", ...roles.map((r) => `members-role-u_ann-${r.value}`)].map((id) => screen.getByTestId(id));
    // iOS takes the switch's own `disabled` and announces it; everything else says it in its state.
    const isOff = (e: Rendered) => (e.props.accessibilityState?.disabled ?? e.props.disabled) === true;
    /** Dimmed itself, or part of something that is. */
    const isDim = (e: Rendered | null): boolean => !!e && (!!e.props.className?.includes("opacity-60") || isDim(e.parent));
    const search = () => screen.getByTestId("members-search");
    expect(controls().filter(isOff)).toHaveLength(0);
    expect([search(), ...controls()].filter(isDim)).toHaveLength(0);
    let fail!: (e: Error) => void;
    onSave.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    await press("members-save");
    expect(controls().filter((c) => !isOff(c)).map((c) => c.props.testID)).toEqual([]);
    expect([search(), ...controls()].filter((c) => !isDim(c)).map((c) => c.props.testID)).toEqual([]);
    expect(search().props.editable).toBe(false);
    expect(search().props.accessibilityState).toEqual({ disabled: true });
    expect(screen.getByTestId("members-save").props.accessibilityState).toMatchObject({ disabled: true, busy: true });
    await act(async () => { fail(new Error("offline")); });
    expect(controls().filter(isOff)).toHaveLength(0);
    expect([search(), ...controls()].filter(isDim)).toHaveLength(0);
    expect(search().props.editable).toBe(true);
    expect(screen.getByTestId("members-save").props.accessibilityState).toMatchObject({ disabled: false, busy: false });
  });

  describe("after the server refused the list", () => {
    const FULL = "This list is shared with as many people as it can be (100). Remove someone to add another.";
    const GONE = "Someone on this list is no longer in this workspace. We took them off. Try again.";
    const tooMany = () => new ApiError("At most 100 members", 400, "too_many_members", undefined, { ok: false });
    const notThere = (...ids: string[]) => new ApiError("Not a member of this workspace", 400, "not_in_workspace", undefined, { ok: false, user_ids: ids });

    it("a list another window filled up: says so and goes on from the list as it is now, with what was changed here", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      const now = [person("u_ann", "editor"), everyone("contributor")];
      onReread.mockResolvedValue(now);
      onSave.mockRejectedValueOnce(tooMany());
      await press("members-save");
      expect(toast).toHaveBeenLastCalledWith(FULL, "error");
      expect(roleOf("u_ann")).toBe("editor");
      expect(roleOf("u_bob")).toBe("contributor");
      expect(screen.getByTestId("members-everyone").props.value).toBe(true);
      await press("members-save");
      expect(onSave).toHaveBeenLastCalledWith([person("u_ann", "editor"), person("u_bob", "contributor"), everyone("contributor")], now);
      expect(screen.queryByTestId("members-sheet")).toBeNull();
    });

    it("somebody added here has left: says so, takes them off, and the next try works", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      await press("members-role-u_ann-editor");
      mockApi.mockResolvedValue({ ok: true, members: names(["u_me", "u_ann"]) });
      onReread.mockResolvedValue([person("u_ann")]);
      onSave.mockRejectedValueOnce(notThere("u_bob"));
      await press("members-save");
      expect(toast).toHaveBeenLastCalledWith(GONE, "error");
      expect(screen.queryByTestId("members-person-u_bob")).toBeNull();
      fireEvent.changeText(screen.getByTestId("members-search"), "bo");
      expect(screen.queryByTestId("members-add-u_bob")).toBeNull(); // the names were read again
      await press("members-save");
      expect(onSave).toHaveBeenLastCalledWith([person("u_ann", "editor")], [person("u_ann")]);
    });

    it("what is changed while the list is read again stays on top of it", async () => {
      await mount([person("u_ann"), person("u_bob"), everyone("viewer")]);
      await press("members-role-u_ann-editor");
      await press("members-role-u_bob-editor");
      let answer!: (m: ShareMember[]) => void;
      onReread.mockImplementation(() => new Promise((r) => { answer = r; }));
      onSave.mockRejectedValueOnce(tooMany());
      await press("members-save");
      fireEvent(screen.getByTestId("members-everyone"), "valueChange", false);
      const now = [person("u_ann"), everyone("contributor")]; // another window took Bob off
      await act(async () => { answer(now); });
      expect(roleOf("u_ann")).toBe("editor");
      expect(screen.queryByTestId("members-person-u_bob")).toBeNull(); // a new role does not bring back who was taken off
      expect(screen.getByTestId("members-everyone").props.value).toBe(false);
      await press("members-save");
      expect(onSave).toHaveBeenLastCalledWith([person("u_ann", "editor")], now);
    });

    it("goes on with what it has when the list cannot be read again", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      onReread.mockRejectedValue(new Error("offline"));
      onSave.mockRejectedValueOnce(notThere("u_bob"));
      await press("members-save");
      await press("members-role-u_ann-editor");
      await press("members-save");
      expect(onSave).toHaveBeenLastCalledWith([person("u_ann", "editor")], [person("u_ann")]);
    });

    it("a sheet closed and opened again before the answer shows the list as it is now", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      let refuse!: (e: Error) => void;
      onSave.mockImplementationOnce(() => new Promise<void>((_, reject) => { refuse = reject; }));
      await press("members-save");
      act(() => setOpen(false));
      const now = [person("u_ann", "editor"), person("u_bob")]; // Bob is back, and was added in another window
      act(() => arrive(now));
      act(() => setOpen(true));
      onReread.mockResolvedValue(now);
      await act(async () => { refuse(notThere("u_bob")); });
      await flush();
      expect(roleOf("u_ann")).toBe("editor");
      expect(roleOf("u_bob")).toBe("viewer");
      await press("members-save");
      expect(onSave).toHaveBeenLastCalledWith(now, now);
    });

    it("an answer that comes after the sheet was closed changes nothing at the next opening", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      let answer!: (m: ShareMember[]) => void;
      onReread.mockImplementation(() => new Promise((r) => { answer = r; }));
      onSave.mockRejectedValueOnce(tooMany());
      await press("members-save");
      act(() => setOpen(false));
      act(() => arrive([person("u_ann", "editor"), everyone()])); // what another window saved meanwhile
      act(() => setOpen(true));
      await flush();
      fireEvent(screen.getByTestId("members-everyone"), "valueChange", false);
      await act(async () => { answer([person("u_bob")]); }); // the list from before that
      expect(roleOf("u_ann")).toBe("editor");
      expect(screen.queryByTestId("members-person-u_bob")).toBeNull();
      expect(screen.getByTestId("members-everyone").props.value).toBe(false);
    });

    it("a refusal the app has no sentence for shows the server's own words, and goes on from the list as it is now", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      onReread.mockResolvedValue([person("u_ann", "editor")]);
      onSave.mockRejectedValueOnce(new ApiError("At most 100 members", 400)); // a server that sends no code yet
      await press("members-save");
      expect(toast).toHaveBeenLastCalledWith("At most 100 members", "error");
      expect(roleOf("u_ann")).toBe("editor");
      expect(roleOf("u_bob")).toBe("contributor");
    });

    it("any other failure says what it is and reads nothing again: the same save can go out as it is", async () => {
      await mount([person("u_ann")]);
      await add("u_bob");
      onSave.mockRejectedValueOnce(new ApiError("Too many requests", 429));
      await press("members-save");
      expect(toast).toHaveBeenLastCalledWith("Too many requests", "error");
      expect(onReread).not.toHaveBeenCalled();
      expect(roleOf("u_bob")).toBe("contributor");
    });
  });
});
