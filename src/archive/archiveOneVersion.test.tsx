/**
 * An entry is addressed by its number inside one version of the archive, and
 * the same number is another file in the next version. So these run the archive
 * screen and the destination picker against a server that keeps versions, and
 * look at the bytes that end up under a name.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import ArchiveRoute from "../../app/file/[id]/archive";
import PickArchiveDestination from "../../app/pick-archive-destination";
import { useArchiveSaveStore } from "./archiveSaveStore";

let mockParams: Record<string, string> = {};
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: () => mockBack() }),
  router: { back: () => mockBack(), push: () => {} },
  Stack: { Screen: () => null },
}));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => "tok123" }));
jest.mock("@/files/workspaceStore", () => ({
  useWorkspaceStore: (sel: (s: { activeId: string }) => unknown) => sel({ activeId: "ws_1" }),
}));
jest.mock("@/files/hooks", () => ({
  useWorkspaces: () => ({ data: [{ id: "ws_1", name: "Personal" }] }),
  useFile: () => ({ data: { workspace_id: "ws_1" }, isError: false, refetch: jest.fn() }),
  useFileList: () => ({ data: { pages: [{ folders: [] }] } }),
}));
const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));

/** One version: name -> bytes, in the order the archive holds them. */
type Files = Record<string, string>;
const mockServer = {
  newest: 1,
  versions: {} as Record<number, Files>,
  /** What a locked file's requests have to carry. */
  unlockToken: null as string | null,
  /** The archive is in the trash, or in a folder that lets people look but take nothing along. */
  trashed: false,
  onlyLook: false,
  offline: false,
  asked: [] as string[],
  /** What was stored in dosya, and what was handed to the share sheet. */
  saved: {} as Files,
  handedOver: {} as Files,
  afterSave: null as null | (() => void),
  afterFetch: null as null | (() => void),

  answer(path: string, body: Record<string, unknown> = {}): unknown {
    const { ApiError } = jest.requireActual("@/api/errors");
    mockServer.asked.push(path);
    if (mockServer.offline) throw new Error("Network request failed");
    const [route, query] = path.split("?");
    const q = new URLSearchParams(query ?? "");
    if (route === "/api/folders/batch") {
      const folders = body.folders as { name: string; parent_id: string | null }[];
      return { ok: true, folders: folders.map((f) => ({ ...f, id: `fld_${f.name}`, created: true })) };
    }
    if (mockServer.trashed || (mockServer.onlyLook && q.get("dl"))) throw new ApiError("File not found", 404);
    if (mockServer.unlockToken && q.get("ut") !== mockServer.unlockToken) throw new ApiError("This file is locked", 403);
    if (route === "/api/files/f1/versions") {
      return { ok: true, current_version: mockServer.newest, versions: Object.keys(mockServer.versions).map((n) => ({ version_number: Number(n) })) };
    }
    // As the real one: anything that is not a number reads as "the newest".
    const files = mockServer.versions[parseInt(q.get("version") ?? "", 10) || mockServer.newest];
    if (!files) throw new ApiError("Version not found", 404);
    const names = Object.keys(files);
    const bytesAt = (i: unknown) => files[names[Number(i)] ?? ""];
    switch (route) {
      case "/api/files/f1/archive":
        return {
          kind: "zip", archiveSize: 9, totalEntries: names.length, truncated: false,
          entries: names.map((name, i) => ({ i, name, size: 1, csize: 1, method: 8, dir: false, encrypted: false, mtime: null })),
        };
      case "/api/files/f1/archive/entry":
        return bytesAt(q.get("i"));
      case "/api/files/f1/archive/save":
        mockServer.saved[body.name as string] = bytesAt(body.i) ?? "no such entry";
        mockServer.afterSave?.();
        return { ok: true, file_id: "file_9", name: body.name, size_bytes: 1 };
      default:
        throw new Error(`unexpected request: ${path}`);
    }
  },
  /** What the address in a picture or a transfer answers. */
  fetch(url: string): string {
    try {
      return mockServer.answer(url.slice(url.indexOf("/api/"))) as string;
    } finally {
      mockServer.afterFetch?.();
    }
  },
};
jest.mock("@/api/client", () => ({
  apiRequest: async (path: string, opts?: { body?: Record<string, unknown> }) => mockServer.answer(path, opts?.body),
}));
jest.mock("@/files/download", () => ({
  // As the real one: a refused transfer reports its status, never the sentence.
  downloadToCache: async (url: string, name: string) => {
    const { ApiError } = jest.requireActual("@/api/errors");
    try {
      mockServer.handedOver[name] = mockServer.fetch(url);
    } catch (err) {
      const { status } = err as { status: number };
      throw new ApiError(`Download failed (${status})`, status);
    }
    return `file:///cache/${name}`;
  },
  shareFile: async () => {},
}));

const FIRST: Files = {
  "contract-draft.txt": "the old draft",
  "contract-signed.txt": "the signed contract",
  "photos/cat.png": "a cat",
  "photos/dog.png": "a dog",
};
/** The same archive with one more file in front, so every number moves by one. */
const SECOND: Files = { "readme.txt": "a readme", ...FIRST };

/** Somebody else, or a sync client, uploads the archive again. */
function uploadAgain() {
  mockServer.newest += 1;
  mockServer.versions[mockServer.newest] = mockServer.newest % 2 === 0 ? SECOND : FIRST;
}
/** The server keeps a limited number of versions, and drops the oldest. */
function dropOldVersions() {
  for (const n of Object.keys(mockServer.versions)) if (Number(n) !== mockServer.newest) delete mockServer.versions[Number(n)];
}

const GONE = "This version no longer exists. Open the file again to see the newest one.";

async function openArchive(params: Record<string, string> = {}) {
  mockParams = { id: "f1", name: "papers.zip", ...params };
  render(<ArchiveRoute />);
  await waitFor(() => screen.getByText("contract-signed.txt"));
}
/** Press a Save on the archive screen, then "Save here" on the screen it opens. */
async function saveWith(testID: string) {
  fireEvent.press(screen.getByTestId(testID));
  cleanup();
  render(<PickArchiveDestination />);
  fireEvent.press(await screen.findByTestId("archive-save-here"));
  await waitFor(() => expect(mockToast).toHaveBeenCalled());
}

beforeEach(() => {
  jest.clearAllMocks();
  useArchiveSaveStore.getState().take();
  Object.assign(mockServer, {
    newest: 1, versions: { 1: FIRST }, unlockToken: null, trashed: false, onlyLook: false, offline: false,
    asked: [], saved: {}, handedOver: {}, afterSave: null, afterFetch: null,
  });
});

describe("a new version arrives while the archive is open", () => {
  it("saves the bytes of the file that was pressed", async () => {
    await openArchive();
    uploadAgain();

    await saveWith("archive-save-contract-signed.txt");

    expect(mockServer.saved).toEqual({ "contract-signed.txt": "the signed contract" });
  });

  it("saves every file of a folder from the version it listed, also when the new one arrives halfway", async () => {
    await openArchive();
    mockServer.afterSave = () => { mockServer.afterSave = null; uploadAgain(); };

    await saveWith("archive-save-photos");

    expect(mockServer.saved).toEqual({ "cat.png": "a cat", "dog.png": "a dog" });
    expect(mockToast).toHaveBeenCalledWith("Saved 2 files into photos");
  });

  it("saves everything from the version it listed", async () => {
    await openArchive();
    uploadAgain();

    await saveWith("archive-save-all");

    expect(mockServer.saved).toEqual({
      "contract-draft.txt": "the old draft", "contract-signed.txt": "the signed contract", "cat.png": "a cat", "dog.png": "a dog",
    });
  });

  it("shows and shares the file that was pressed", async () => {
    await openArchive();
    uploadAgain();

    fireEvent.press(screen.getByTestId("archive-entry-contract-signed.txt"));
    await waitFor(() => expect(mockServer.handedOver).toEqual({ "contract-signed.txt": "the signed contract" }));

    fireEvent.press(screen.getByTestId("archive-dir-photos"));
    fireEvent.press(await screen.findByTestId("archive-entry-cat.png"));
    const picture = await screen.findByTestId("archive-preview-image");
    expect(mockServer.fetch(picture.props.source.uri)).toBe("a cat");
  });
});

describe("which version it reads", () => {
  it("asks which version is the newest before it lists anything, when it was not told", async () => {
    mockServer.newest = 4;
    mockServer.versions = { 4: SECOND };
    await openArchive();
    expect(mockServer.asked).toEqual(["/api/files/f1/versions", "/api/files/f1/archive?version=4"]);
  });

  it("reads the version it was told, and asks nothing else", async () => {
    uploadAgain();
    await openArchive({ version: "1" });
    expect(screen.queryByText("readme.txt")).toBeNull();
    expect(mockServer.asked).toEqual(["/api/files/f1/archive?version=1"]);
  });

  it("does not take a word in a link for a version", async () => {
    await openArchive({ version: "latest" });
    expect(mockServer.asked).toEqual(["/api/files/f1/versions", "/api/files/f1/archive?version=1"]);
  });

  it("lists nothing when it cannot find out, and Try again asks once more", async () => {
    mockServer.offline = true;
    mockParams = { id: "f1", name: "papers.zip" };
    render(<ArchiveRoute />);
    await waitFor(() => screen.getByTestId("archive-error"));
    expect(mockServer.asked).toEqual(["/api/files/f1/versions"]);

    mockServer.offline = false;
    fireEvent.press(screen.getByTestId("archive-error-retry"));
    await waitFor(() => screen.getByText("contract-signed.txt"));
  });

  it("closes an open picture when the screen moves to another version", async () => {
    await openArchive({ version: "1" });
    fireEvent.press(screen.getByTestId("archive-dir-photos"));
    fireEvent.press(await screen.findByTestId("archive-entry-cat.png"));
    await screen.findByTestId("archive-preview-image");

    uploadAgain();
    mockParams = { ...mockParams, version: "2" };
    screen.rerender(<ArchiveRoute />);

    // Back at the top of the new version, not in a folder it may not have.
    await waitFor(() => screen.getByText("readme.txt"));
    expect(screen.queryByTestId("archive-preview-image")).toBeNull();
  });
});

describe("a locked archive that was opened with its password", () => {
  beforeEach(() => { mockServer.unlockToken = "t/1+2"; });

  it("is listed, shown, shared and saved with the unlock token", async () => {
    await openArchive({ ut: "t/1+2" });

    fireEvent.press(screen.getByTestId("archive-entry-contract-signed.txt"));
    await waitFor(() => expect(mockServer.handedOver).toEqual({ "contract-signed.txt": "the signed contract" }));
    fireEvent.press(screen.getByTestId("archive-dir-photos"));
    fireEvent.press(await screen.findByTestId("archive-entry-cat.png"));
    const picture = await screen.findByTestId("archive-preview-image");
    expect(mockServer.fetch(picture.props.source.uri)).toBe("a cat");
    fireEvent.press(screen.getByTestId("archive-chip-0"));

    await saveWith("archive-save-photos");
    expect(mockServer.saved).toEqual({ "cat.png": "a cat", "dog.png": "a dog" });
  });
});

describe("the version was removed on the server", () => {
  it("says so instead of a list, and opens the newer version on request", async () => {
    uploadAgain();
    dropOldVersions();
    mockParams = { id: "f1", name: "papers.zip", version: "1" };
    render(<ArchiveRoute />);

    await waitFor(() => screen.getByText(GONE));
    fireEvent.press(screen.getByText("Open newer version"));

    await waitFor(() => screen.getByText("readme.txt"));
    await saveWith("archive-save-contract-signed.txt");
    expect(mockServer.saved).toEqual({ "contract-signed.txt": "the signed contract" });
  });

  it("says so when one file is saved, and stores nothing", async () => {
    await openArchive();
    uploadAgain();
    dropOldVersions();

    await saveWith("archive-save-contract-signed.txt");

    expect(mockToast.mock.calls).toEqual([[GONE, "error"]]);
    expect(mockServer.saved).toEqual({});
  });

  it("says so after a folder that was saved only in part, and stops asking", async () => {
    await openArchive();
    mockServer.afterSave = () => { uploadAgain(); dropOldVersions(); };

    await saveWith("archive-save-all");

    expect(mockToast.mock.calls).toEqual([[`Saved 1 file into papers, 3 failed (photos/dog.png)\n${GONE}`, "error"]]);
    expect(mockServer.asked.filter((p) => p.includes("/archive/save"))).toHaveLength(2);
  });

  it("says so when a file is opened, not that the transfer failed", async () => {
    await openArchive();
    uploadAgain();
    dropOldVersions();

    fireEvent.press(screen.getByTestId("archive-entry-contract-signed.txt"));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(GONE, "error"));
  });

  it("says so for a locked archive that was opened with its password", async () => {
    mockServer.unlockToken = "t/1+2";
    await openArchive({ ut: "t/1+2" });
    uploadAgain();
    dropOldVersions();

    fireEvent.press(screen.getByTestId("archive-entry-contract-signed.txt"));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(GONE, "error"));
  });
});

// The server answers a transfer with the same 404 for all of these.
describe("a file cannot be handed over, but its version is still there", () => {
  const FAILED = "This entry could not be transferred.";
  async function open(version: string) {
    uploadAgain();
    await openArchive({ version });
  }
  async function tap() {
    fireEvent.press(screen.getByTestId("archive-entry-contract-signed.txt"));
    await waitFor(() => expect(mockToast).toHaveBeenCalled());
  }

  it.each(["1", "2"])("does not say version %s is gone in a folder that only lets people look", async (version) => {
    mockServer.onlyLook = true;
    await open(version);
    await tap();
    expect(mockToast.mock.calls).toEqual([[FAILED, "error"]]);
  });

  it("does not say so when the archive was moved to the trash", async () => {
    await open("1");
    mockServer.trashed = true;
    await tap();
    expect(mockToast.mock.calls).toEqual([[FAILED, "error"]]);
  });

  it("does not say so when it cannot find out", async () => {
    await open("1");
    dropOldVersions();
    mockServer.afterFetch = () => { mockServer.offline = true; };
    await tap();
    expect(mockToast.mock.calls).toEqual([[FAILED, "error"]]);
  });
});
