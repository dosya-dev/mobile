import { renderHook } from "@testing-library/react-native";
import { useAlbumState } from "./useAlbumEnabled";

const mockWs = { value: { id: "w1", album_enabled: 1, e2ee_mode: 0 } as { id: string; album_enabled: number; e2ee_mode: number } };
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [mockWs.value], isLoading: false }) }));
jest.mock("@/files/workspaceStore", () => ({ useWorkspaceStore: (sel: (s: { activeId: string }) => unknown) => sel({ activeId: "w1" }) }));
const mockPerms = { value: { permissions: undefined as Record<string, boolean> | undefined, isError: false } };
jest.mock("@/workspace/usePermissions", () => ({ usePermissions: () => mockPerms.value }));

describe("useAlbumState", () => {
  it("waits while the permission map is on its way", () => {
    mockPerms.value = { permissions: undefined, isError: false };
    expect(renderHook(() => useAlbumState()).result.current).toBe("loading");
  });

  it("is off, not loading forever, when the permission map failed to load", () => {
    mockPerms.value = { permissions: undefined, isError: true };
    expect(renderHook(() => useAlbumState()).result.current).toBe("off");
  });

  it("is on once the map grants access_album", () => {
    mockPerms.value = { permissions: { access_album: true }, isError: false };
    expect(renderHook(() => useAlbumState()).result.current).toBe("on");
  });
});
