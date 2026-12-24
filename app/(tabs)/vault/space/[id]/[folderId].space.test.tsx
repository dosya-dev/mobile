/**
 * The folder screen when the person moves on while files are on their way:
 * into another Space, to another storage workspace, or out of an unlocked
 * Vault. The store and its real engine run here; only the encryption library's
 * calls are faked, so a test can hold an upload open.
 */
type Deps = { ws: { workspaceId: string }; api: { commit: (body: unknown) => Promise<unknown> } };
const mockLib = {
  uploads: [] as string[],
  committed: [] as string[],
  waiting: [] as { done: () => void; fail: (message: string) => void }[],
};
jest.mock("@dosya-dev/e2ee-client", () => ({
  WorkspaceRekeyedError: class extends Error {},
  createHighWaterPersistence: () => ({ load: async () => undefined, onAdvance: () => () => {} }),
  unlock: async () => ({ kek: new Uint8Array(1), identity: {} }),
  openWorkspace: async (_a: unknown, _s: unknown, id: string) => ({ workspaceId: id, wk: new Uint8Array(1), wkVersion: 1 }),
  readWorkspaceName: async () => null,
  renameWorkspace: async () => {},
  openHeadSnapshot: async (_a: unknown, _s: unknown, ws: { workspaceId: string }) => ({
    folder: async (folderId: string) =>
      // The other half of the top of a Space: nothing in it here.
      new Map(folderId === "" ? [] : [["f", { id: "f", name: `${ws.workspaceId}:${folderId}`, kind: "file", meta: {}, timestamp: 1 }]]),
  }),
  uploadFileStreaming: async (deps: Deps, folderId: string, name: string) => {
    const where = `${name} -> ${deps.ws.workspaceId}:${folderId}`;
    mockLib.uploads.push(where);
    await new Promise<void>((done, reject) => mockLib.waiting.push({ done, fail: (m) => reject(new Error(m)) }));
    await deps.api.commit({});
    mockLib.committed.push(where);
    return { fileId: `id-${name}` };
  },
}));
jest.mock("@/lib/keychain", () => ({ getItem: async () => null, setItem: async () => {}, deleteItem: async () => {} }));
jest.mock("@/vault/cache", () => ({ cachePathFor: jest.fn(), cachedFile: jest.fn(), createCacheSink: jest.fn(), wipeVaultCache: async () => {} }));
jest.mock("@/vault/fileSource", () => ({ fileSourceFromUri: async () => ({ totalSize: 4, boundaries: [{ offset: 0, size: 4 }], read: async () => new Uint8Array(4), close: () => {} }) }));

const mockParams: { id: string; folderId: string; name?: string } = { id: "ws-a", folderId: "root" };
const mockDismissTo = jest.fn();
const mockRouter = { push: jest.fn(), back: jest.fn(), dismissTo: mockDismissTo };
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ ...mockParams }),
  useRouter: () => mockRouter,
  // A focused screen runs the callback on mount, and again when it changes.
  useFocusEffect: (cb: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").useEffect(cb, [cb]);
  },
  Stack: { Screen: (props: { options?: { headerRight?: () => unknown } }) => (props.options?.headerRight?.() ?? null) as never },
}));
const mockPickPhotos = jest.fn();
jest.mock("@/upload/pickers", () => ({ pickPhotos: () => mockPickPhotos(), pickDocuments: jest.fn(), scanDocument: jest.fn() }));
const mockDeleted: string[] = [];
jest.mock("expo-file-system", () => ({
  File: class {
    uri: string;
    constructor(uri: string) { this.uri = uri; }
    delete() { mockDeleted.push(this.uri); }
  },
}));
jest.mock("@/files/saveToDevice", () => ({ saveToDevice: jest.fn(), saveOutcomeMessage: jest.fn(), SaveCancelled: class extends Error {} }));
jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn(), addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })), NetworkStateType: { WIFI: "WIFI" } }));
jest.mock("@/auth/authStore", () => ({ useAuthStore: { getState: () => ({ user: { id: "u1" } }) } }));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [] }) }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import SpaceFolderScreen from "./[folderId]";
import { useWorkspaceStore } from "@/files/workspaceStore";
import { finishSheetDismissal } from "@/ui/sheetTesting";
import { createVaultEngine } from "@/vault/engine";
import { lockVaultForPurge, useVault } from "@/vault/store";

const vault = () => useVault.getState();
/** Goes to the screen of a folder, the way the router shows one. */
function show(id: string, folderId = "root") {
  Object.assign(mockParams, { id, folderId });
  return render(<SpaceFolderScreen key={`${id}/${folderId}`} />);
}
const listed = (name: string) => waitFor(() => expect(screen.getByText(name)).toBeTruthy());

/** Picks photos on the screen, and waits until the first one is on its way. */
async function uploadPhotos(...names: string[]) {
  mockPickPhotos.mockResolvedValueOnce(names.map((name) => ({ uri: `file:///tmp/${name}`, name })));
  fireEvent.press(screen.getByTestId("vault-add"));
  fireEvent.press(screen.getByText("Upload photos or videos"));
  finishSheetDismissal();
  await waitFor(() => expect(mockLib.waiting).toHaveLength(1));
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** Lets the file on its way finish, and every one that starts because of it. */
async function finishUploads() {
  while (mockLib.waiting.length > 0) {
    mockLib.waiting.shift()!.done();
    await settle();
  }
}

beforeEach(async () => {
  for (const list of [mockLib.uploads, mockLib.committed, mockLib.waiting, mockDeleted]) list.length = 0;
  mockDismissTo.mockClear();
  useWorkspaceStore.setState({ activeId: "gw-1", hydrated: true });
  vault().__setEngine(createVaultEngine({
    runtime: async () => {},
    client: () => ({ api: { commit: async () => ({ version: 1 }), putWorkspaceScope: async () => {} } as never, transport: {} as never }),
  }));
  // Signs out, so that no file left over from the test before is offered again.
  await lockVaultForPurge("u1");
  useVault.setState({
    hasIdentity: true,
    spaces: [
      { id: "ws-a", name: "Private", selfFounded: true, globalWorkspaceId: "gw-1", shared: false },
      { id: "ws-t", name: "Team", selfFounded: false, globalWorkspaceId: "gw-9", shared: true },
      { id: "ws-l", name: "Old", selfFounded: true, globalWorkspaceId: null, shared: false },
    ],
  });
  await vault().unlock("p");
});

describe("photos picked in a Space", () => {
  it("all go into that Space, also the ones whose turn comes after another Space was opened", async () => {
    const before = show("ws-a");
    await listed("ws-a:root");
    await uploadPhotos("1.jpg", "2.jpg", "3.jpg");
    before.unmount();
    await act(async () => { await vault().openSpace("ws-t"); });
    show("ws-t");
    await listed("ws-t:root");
    await finishUploads();
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:root", "2.jpg -> ws-a:root", "3.jpg -> ws-a:root"]);
    expect(mockDeleted).toEqual(["file:///tmp/1.jpg", "file:///tmp/2.jpg", "file:///tmp/3.jpg"]);
    expect(screen.getByText("ws-t:root")).toBeTruthy();
    expect(vault().activeSpaceId).toBe("ws-t");
  });

  it("show as on their way after leaving the screen and coming back, in every folder and Space, until the last one is in", async () => {
    const before = show("ws-a", "fold");
    await listed("ws-a:fold");
    await uploadPhotos("1.jpg", "2.jpg");
    before.unmount();
    for (const [id, folderId] of [["ws-a", "root"], ["ws-t", "root"], ["ws-a", "fold"]] as const) {
      const visit = show(id, folderId);
      await listed(`${id}:${folderId}`);
      expect(screen.getByText("1.jpg")).toBeTruthy();
      expect(screen.queryByText("Retry")).toBeNull();
      visit.unmount();
    }
    show("ws-a", "fold");
    await listed("ws-a:fold");
    mockLib.waiting.shift()!.done();
    await waitFor(() => expect(screen.getByText("2.jpg")).toBeTruthy());
    expect(screen.queryByText("1.jpg")).toBeNull();
    await finishUploads();
    expect(screen.queryByText("2.jpg")).toBeNull();
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:fold", "2.jpg -> ws-a:fold"]);
  });

  it("all go into that Space, also after a switch to another storage workspace", async () => {
    show("ws-a", "fold");
    await listed("ws-a:fold");
    await uploadPhotos("1.jpg", "2.jpg");
    await act(async () => { await useWorkspaceStore.getState().setActive("gw-2"); });
    await finishUploads();
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:fold", "2.jpg -> ws-a:fold"]);
  });

  it("go there on Retry too, pressed on the screen of another Space, which stays open", async () => {
    const before = show("ws-a", "fold");
    await listed("ws-a:fold");
    await uploadPhotos("1.jpg");
    mockLib.waiting.shift()!.fail("Network request failed");
    await settle();
    before.unmount();
    show("ws-t");
    await listed("ws-t:root");
    const row = Object.keys(vault().transfers)[0]!;
    fireEvent.press(screen.getByTestId(`vault-transfer-retry-${row}`));
    await waitFor(() => expect(mockLib.waiting).toHaveLength(1));
    await finishUploads();
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:fold"]);
    expect(mockDeleted).toEqual(["file:///tmp/1.jpg"]);
    expect(vault().transfers).toEqual({});
    expect(vault().activeSpaceId).toBe("ws-t");
    expect(screen.getByText("ws-t:root")).toBeTruthy();
  });

  it("stop when the Vault is locked, all of them, and can be sent again one by one once it is unlocked", async () => {
    show("ws-a");
    await listed("ws-a:root");
    await uploadPhotos("1.jpg", "2.jpg", "3.jpg");
    await act(async () => { await vault().lock(); });
    await finishUploads();
    expect(mockLib.committed).toEqual([]);
    expect(mockDeleted).toEqual([]);
    expect(JSON.stringify(vault())).not.toContain(".jpg");

    await act(async () => { await vault().unlock("p"); });
    await listed("ws-a:root");
    const rows = Object.values(vault().transfers);
    expect(rows.map((t) => t.name)).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
    for (const t of rows) {
      fireEvent.press(screen.getByTestId(`vault-transfer-retry-${t.id}`));
      await waitFor(() => expect(mockLib.waiting).toHaveLength(1));
      await finishUploads();
    }
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:root", "2.jpg -> ws-a:root", "3.jpg -> ws-a:root"]);
    expect(mockDeleted).toEqual(["file:///tmp/1.jpg", "file:///tmp/2.jpg", "file:///tmp/3.jpg"]);
    expect(vault().transfers).toEqual({});
  });

  it("can be sent again after an unlock too when they had failed before the lock, and their copies stay until then", async () => {
    show("ws-a");
    await listed("ws-a:root");
    await uploadPhotos("1.jpg", "2.jpg");
    mockLib.waiting.shift()!.fail("Network request failed");
    await settle();
    await act(async () => { await vault().lock(); });
    await finishUploads();
    await act(async () => { await vault().unlock("p"); });
    await listed("ws-a:root");
    expect(mockDeleted).toEqual([]);
    const rows = Object.values(vault().transfers);
    expect(rows.map((t) => t.name)).toEqual(["1.jpg", "2.jpg"]);
    fireEvent.press(screen.getByTestId(`vault-transfer-retry-${rows[0]!.id}`));
    await waitFor(() => expect(mockLib.waiting).toHaveLength(1));
    await finishUploads();
    expect(mockLib.committed).toEqual(["1.jpg -> ws-a:root"]);
    expect(mockDeleted).toEqual(["file:///tmp/1.jpg"]);
    fireEvent.press(screen.getByTestId(`vault-transfer-dismiss-${rows[1]!.id}`));
    expect(mockDeleted).toEqual(["file:///tmp/1.jpg", "file:///tmp/2.jpg"]);
    expect(vault().transfers).toEqual({});
  });

  it("stop for good when the Vault is unlocked again while they were still on their way", async () => {
    show("ws-a");
    await listed("ws-a:root");
    await uploadPhotos("1.jpg", "2.jpg");
    await act(async () => { await vault().lock(); });
    await act(async () => { await vault().unlock("p"); });
    await listed("ws-a:root");
    await finishUploads();
    expect(mockLib.committed).toEqual([]);
    expect(Object.values(vault().transfers).map((t) => t.name)).toEqual(["1.jpg", "2.jpg"]);
    expect(screen.getAllByText("Retry")).toHaveLength(2);
  });
});

describe("after a switch to another storage workspace", () => {
  it("a Space of the one before is gone from the screen, and back after switching back", async () => {
    show("ws-a");
    await listed("ws-a:root");
    expect(mockDismissTo).not.toHaveBeenCalled();
    await act(async () => { await useWorkspaceStore.getState().setActive("gw-2"); });
    expect(screen.queryByText("ws-a:root")).toBeNull();
    // Nothing to add a file with either.
    expect(screen.queryByTestId("vault-add")).toBeNull();
    expect(mockDismissTo).toHaveBeenCalledWith("/vault");

    await act(async () => { await useWorkspaceStore.getState().setActive("gw-1"); });
    await listed("ws-a:root");
    expect(screen.getByTestId("vault-add")).toBeTruthy();
  });

  it("it is not opened either when its screen comes up only now", async () => {
    useWorkspaceStore.setState({ activeId: "gw-2" });
    show("ws-a");
    await settle();
    expect(vault().activeSpaceId).toBeNull();
    expect(screen.queryByTestId("vault-add")).toBeNull();
    expect(mockDismissTo).toHaveBeenCalledWith("/vault");
  });

  it.each([["shared with me", "ws-t"], ["in no storage workspace", "ws-l"]])("a Space %s stays", async (_what, id) => {
    show(id);
    await listed(`${id}:root`);
    await act(async () => { await useWorkspaceStore.getState().setActive("gw-2"); });
    await listed(`${id}:root`);
    expect(screen.getByTestId("vault-add")).toBeTruthy();
    expect(mockDismissTo).not.toHaveBeenCalled();
  });
});
