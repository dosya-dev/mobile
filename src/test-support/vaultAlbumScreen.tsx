import type { ReactElement, ReactNode } from "react";
import { render } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useVault } from "@/vault/store";
import type { VaultEngine } from "@/vault/engine";
import type { PhotoIndexEntry } from "@/vault/album/format.generated";
import { __resetVaultAlbumHooks, vaultAlbumContext } from "@/vault/album/hooks";
import { createMemoryVaultOps } from "./memoryVaultOps";

/**
 * Shared setup for the Vault album screen tests: an unlocked Vault with Space
 * "ws-1" (scope "gw-1") open on an in-memory Space, and a renderer with a
 * leak-safe QueryClient. Each test file still declares its own jest.mock
 * lines (they are hoisted per file).
 */
export function openMemorySpace(opts: { writable?: boolean } = {}) {
  __resetVaultAlbumHooks();
  const mem = createMemoryVaultOps({ writable: opts.writable ?? true });
  const engine = {
    albumOps: () => mem.ops,
    lock: () => {},
    openWorkspace: async () => {},
    downloadFileTo: async (_f: string, _id: string, sink: (b: Uint8Array, i: number) => Promise<void>) => { await sink(new Uint8Array([1]), 0); return { totalSize: 1 }; },
  } as unknown as VaultEngine;
  useVault.getState().__setEngine(engine);
  useVault.setState({
    status: "unlocked",
    activeSpaceId: "ws-1",
    error: null,
    spaces: [{ id: "ws-1", name: "Holiday", selfFounded: true, globalWorkspaceId: "gw-1", shared: false }],
  });
  return { mem, ctx: () => vaultAlbumContext("ws-1")! };
}

/** An index entry (and its file in the Space, so nothing prunes it). */
export function photo(mem: ReturnType<typeof createMemoryVaultOps>, fileId: string, takenAt: string, extra: Partial<PhotoIndexEntry> = {}): PhotoIndexEntry {
  mem.addFile("root", fileId, `${fileId}.jpg`);
  return { fileId, folderId: "root", ref: "0123456789abcdef", taken_at: Date.parse(takenAt) / 1000, w: 4, h: 3, kind: "image", thumb: null, ...extra };
}

export function renderWithClient(ui: ReactElement) {
  // An explicit gcTime on both caches (src/lib/queryClientLeakGuard.test.ts).
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const Wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return { qc, ...render(ui, { wrapper: Wrapper }) };
}
