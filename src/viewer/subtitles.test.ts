import { getDownloadUrl, listFiles } from "@/files/api";
import { renderHook, waitFor } from "@testing-library/react-native";
import { baseName, findSidecarUrl, pickSidecar, useSidecarSubtitle } from "./subtitles";

jest.mock("@/files/api", () => ({ listFiles: jest.fn(), getDownloadUrl: jest.fn() }));

const mockList = listFiles as jest.MockedFunction<typeof listFiles>;
const mockUrl = getDownloadUrl as jest.MockedFunction<typeof getDownloadUrl>;
const f = (id: string, name: string) => ({ id, name });

beforeEach(() => jest.clearAllMocks());

describe("baseName", () => {
  it("drops only the last extension", () => {
    expect(baseName("Trip.2026.mkv")).toBe("Trip.2026");
    expect(baseName("noext")).toBe("noext");
    expect(baseName(".hidden")).toBe(".hidden");
  });
});

describe("pickSidecar", () => {
  it("finds the .srt or .vtt with the same name, ignoring case", () => {
    expect(pickSidecar([f("1", "Other.srt"), f("2", "trip.SRT")], "Trip.mkv")?.id).toBe("2");
    expect(pickSidecar([f("3", "Trip.vtt")], "Trip.mkv")?.id).toBe("3");
  });

  it("prefers SubRip to WebVTT, and the exact name to a language-tagged one", () => {
    expect(pickSidecar([f("v", "Trip.vtt"), f("s", "Trip.srt")], "Trip.mkv")?.id).toBe("s");
    expect(pickSidecar([f("en", "Trip.en.srt"), f("x", "Trip.srt")], "Trip.mkv", "en")?.id).toBe("x");
  });

  it("takes the app's language among tagged files", () => {
    const files = [f("en", "Trip.en.srt"), f("de", "Trip.de.srt")];
    expect(pickSidecar(files, "Trip.mkv", "de-AT")?.id).toBe("de");
    expect(pickSidecar(files, "Trip.mkv", "fr")?.id).toBe("en");
  });

  it("ignores other names, other types and longer names that only start the same", () => {
    expect(pickSidecar([f("1", "Trip.mkv"), f("2", "Trip.txt"), f("3", "Trip 2.srt"), f("4", "Trip.director.cut.srt")], "Trip.mkv")).toBeNull();
  });
});

describe("findSidecarUrl", () => {
  const page = (files: { id: string; name: string }[]) =>
    ({ folders: [], files, breadcrumbs: [], pagination: {} }) as unknown as Awaited<ReturnType<typeof listFiles>>;

  it("searches the video's own folder and presigns the match", async () => {
    mockList.mockResolvedValue(page([f("v", "Trip.mkv"), f("s", "Trip.srt")]));
    mockUrl.mockResolvedValue("https://r2.test/Trip.srt?sig");
    const url = await findSidecarUrl({ workspaceId: "w1", folderId: "d1", videoName: "Trip.mkv" });
    expect(mockList).toHaveBeenCalledWith({ workspaceId: "w1", folderId: "d1", q: "Trip", perPage: 100 });
    expect(mockUrl).toHaveBeenCalledWith("s");
    expect(url).toBe("https://r2.test/Trip.srt?sig");
  });

  it("is null when there is no caption file, without presigning anything", async () => {
    mockList.mockResolvedValue(page([f("v", "Trip.mkv")]));
    expect(await findSidecarUrl({ workspaceId: "w1", folderId: null, videoName: "Trip.mkv" })).toBeNull();
    expect(mockUrl).not.toHaveBeenCalled();
  });

  it("is null when the lookup fails: captions never stop a video playing", async () => {
    mockList.mockRejectedValue(new Error("offline"));
    expect(await findSidecarUrl({ workspaceId: "w1", folderId: null, videoName: "Trip.mkv" })).toBeNull();
  });
});

describe("useSidecarSubtitle", () => {
  const page = (files: { id: string; name: string }[]) => ({ folders: [], files, breadcrumbs: [], pagination: {} });

  it("looks nothing up off the libVLC route", () => {
    const { result } = renderHook(() => useSidecarSubtitle({ id: "v", name: "Trip.mkv" }, "w1", false));
    expect(result.current).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });

  it("answers the URL for this video only", async () => {
    mockList.mockResolvedValue(page([f("s", "Trip.srt")]) as never);
    mockUrl.mockResolvedValue("https://r2.test/Trip.srt");
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useSidecarSubtitle({ id, name: "Trip.mkv", folder_id: "d1" }, "w1", true),
      { initialProps: { id: "v1" } },
    );
    await waitFor(() => expect(result.current).toBe("https://r2.test/Trip.srt"));
    mockList.mockReturnValue(new Promise(() => {}));
    rerender({ id: "v2" });
    expect(result.current).toBeNull();
  });
});
