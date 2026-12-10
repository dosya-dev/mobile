/**
 * "Select all" in the Add songs sheet: ticks only songs not in the list,
 * is tri-state, follows the search, reads the pages not loaded yet, and
 * stops at the list's song limit with a note.
 */
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AddSongsSheet } from "./AddSongsSheet";
import { getLibrary } from "../api";
import { collectTexts, leftoverEnglish, renderInLocale } from "../../../test-utils/i18n-sweep";

jest.mock("../api", () => ({ ...jest.requireActual("../api"), getLibrary: jest.fn() }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("./ListCover", () => ({ ...jest.requireActual("./ListCover"), ListCover: () => null }));

const song = (id: string) => ({ file_id: id, name: `${id}.mp3`, folder_id: null, extension: "mp3", size_bytes: 1, created_at: 1, title: `Song ${id}` });
const ids = (prefix: string, from: number, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${from + i}`);
/** Library pages by search, then by cursor ("" = the first page). */
type Pages = Record<string, Record<string, { items: string[]; next: string | null }>>;

const flush = async () => { await act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); }); };
const cursors = () => (getLibrary as jest.Mock).mock.calls.map(([, p]) => p.cursor).filter(Boolean);

function serve(pages: Pages) {
  (getLibrary as jest.Mock).mockImplementation(async (_ws: string, p: { q?: string; cursor?: string }) => {
    const byCursor = pages[p.q ?? ""] ?? { "": { items: [], next: null } };
    const page = byCursor[p.cursor ?? ""] ?? { items: [], next: null };
    const total = Object.values(byCursor).reduce((n, x) => n + x.items.length, 0);
    return { view: "songs", total, next_cursor: page.next, truncated: false, items: page.items.map(song) };
  });
}

function sheet(existing: Iterable<string>, onAdd = jest.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  return <QueryClientProvider client={qc}><AddSongsSheet visible wsId="w1" existingIds={new Set(existing)} onClose={jest.fn()} onAdd={onAdd} /></QueryClientProvider>;
}

async function mount(pages: Pages, existing: Iterable<string> = [], onAdd = jest.fn()) {
  serve(pages);
  render(sheet(existing, onAdd));
  await flush();
}

const selectAll = () => screen.getByTestId("add-songs-select-all");
const checked = () => selectAll().props.accessibilityState.checked;
const confirmText = () => collectTexts().find((x) => /^Add \d/.test(x)) ?? "";
const press = async (id: string) => { fireEvent.press(screen.getByTestId(id)); await flush(); };

beforeEach(() => { jest.clearAllMocks(); });
afterEach(flush);

describe("AddSongsSheet: Select all", () => {
  it("ticks only the songs not in the list and counts them on the button", async () => {
    await mount({ "": { "": { items: ["f0", "f1", "f2"], next: null } } }, ["f1"]);
    expect(selectAll().props.accessibilityRole).toBe("checkbox");
    expect(selectAll().props.accessibilityLabel).toBe("Select all");
    expect(checked()).toBe(false);
    await press("add-songs-select-all");
    expect(screen.getByTestId("add-song-f0").props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId("add-song-f2").props.accessibilityState.checked).toBe(true);
    expect(checked()).toBe(true);
    expect(confirmText()).toBe("Add 2 songs");
  });

  it("is none, mixed, all, and unticking clears the search", async () => {
    await mount({ "": { "": { items: ["f0", "f1", "f2"], next: null } } });
    await press("add-song-f1");
    expect(checked()).toBe("mixed");
    await press("add-songs-select-all");
    expect(checked()).toBe(true);
    expect(confirmText()).toBe("Add 3 songs");
    await press("add-songs-select-all");
    expect(checked()).toBe(false);
    expect(screen.getByTestId("add-songs-confirm").props.accessibilityState.disabled).toBe(true);
  });

  it("keeps manual ticks across a search and applies to the new results", async () => {
    await mount({ "": { "": { items: ["f0", "f1"], next: null } }, b: { "": { items: ["b0", "b1"], next: null } } });
    await press("add-song-f0");
    fireEvent.changeText(screen.getByTestId("add-songs-search"), "b");
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    await flush();
    expect(screen.getByTestId("add-song-b0")).toBeTruthy();
    expect(checked()).toBe(false);
    await press("add-songs-select-all");
    expect(checked()).toBe(true);
    expect(confirmText()).toBe("Add 3 songs");
    await press("add-songs-select-all");
    expect(confirmText()).toBe("Add 1 song");
  });

  it("reads the pages not loaded yet and ticks every matching song", async () => {
    const onAdd = jest.fn();
    await mount({ "": {
      "": { items: ids("f", 0, 5), next: "5" },
      "5": { items: ids("f", 5, 5), next: "10" },
      "10": { items: ids("f", 10, 3), next: null },
    } }, ["f2"], onAdd);
    expect(checked()).toBe(false);
    await press("add-songs-select-all");
    expect(cursors()).toEqual(["5", "10"]);
    expect(checked()).toBe(true);
    expect(confirmText()).toBe("Add 12 songs");
    expect(screen.queryByTestId("add-songs-room-note")).toBeNull();
    await press("add-songs-confirm");
    expect(onAdd.mock.calls[0][0]).toEqual([...ids("f", 0, 13)].filter((x) => x !== "f2"));
  });

  it("ticks only as many as still fit and says so", async () => {
    await mount({ "": { "": { items: ids("f", 0, 20), next: null } } }, ids("x", 0, 4990));
    await press("add-songs-select-all");
    expect(confirmText()).toBe("Add 10 songs");
    expect(checked()).toBe(true);
    expect(collectTexts()).toContain("Only 10 more songs fit.");
    await press("add-songs-select-all");
    expect(screen.queryByTestId("add-songs-room-note")).toBeNull();
  });

  it("stops reading pages once the room is filled", async () => {
    await mount({ "": {
      "": { items: ids("f", 0, 6), next: "6" },
      "6": { items: ids("f", 6, 6), next: "12" },
      "12": { items: ids("f", 12, 6), next: null },
    } }, ids("x", 0, 4992));
    await press("add-songs-select-all");
    expect(cursors()).toEqual(["6"]);
    expect(confirmText()).toBe("Add 8 songs");
    expect(collectTexts()).toContain("Only 8 more songs fit.");
  });

  it("is disabled when every result is already in the list", async () => {
    await mount({ "": { "": { items: ["f0", "f1"], next: null } } }, ["f0", "f1"]);
    expect(selectAll().props.accessibilityState.disabled).toBe(true);
  });
});

describe("AddSongsSheet: empty and error states", () => {
  it("says no songs were found", async () => {
    await mount({ "": { "": { items: [], next: null } } });
    expect(screen.getByTestId("add-songs-empty")).toBeTruthy();
    expect(screen.getByText("No songs found")).toBeTruthy();
  });

  it("says a failed read failed, not 'No songs found', and Try again reads again", async () => {
    (getLibrary as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    render(sheet([]));
    await flush();
    expect(screen.getByText("We couldn't load your songs")).toBeTruthy();
    expect(screen.queryByText("No songs found")).toBeNull();
    serve({ "": { "": { items: ["f0"], next: null } } });
    await press("add-songs-error-retry");
    expect(screen.getByText("Song f0")).toBeTruthy();
  });
});

describe("AddSongsSheet strings", () => {
  it("every shipped language has Select all and the room note", () => {
    const dir = join(__dirname, "../../i18n/messages");
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBe(40);
    for (const f of files) {
      const m = JSON.parse(readFileSync(join(dir, f), "utf8")) as Record<string, string>;
      expect([f, !!m["common.action.selectAll"]]).toEqual([f, true]);
      expect([f, /^\{count, plural, .*#/.test(m["music.label.onlyCountMoreSongsFit"] ?? "")]).toEqual([f, true]);
    }
  });

  it.each(["de", "ar"] as const)("in %s, Select all and the room note have no leftover English", async (locale) => {
    serve({ "": { "": { items: ids("f", 0, 4), next: null } } });
    const view = await renderInLocale(sheet(ids("x", 0, 4998)), locale);
    await flush();
    fireEvent.press(view.getByTestId("add-songs-select-all"));
    await flush();
    expect(view.getByTestId("add-songs-room-note")).toBeTruthy();
    expect(leftoverEnglish(collectTexts(), locale, { allow: ids("Song f", 0, 4) })).toEqual([]);
  });
});
