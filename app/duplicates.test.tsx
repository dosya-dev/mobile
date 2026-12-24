import { Platform } from "react-native";
import { act, render, screen, fireEvent, waitFor, waitForElementToBeRemoved } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DuplicatesScreen from "./duplicates";
import { getDuplicates, deleteDuplicates } from "@/duplicates/api";
import { toast } from "@/ui/toast";
import { ConfirmDialog } from "@/ui/ConfirmDialog";

jest.mock("@/ui/toast", () => ({ toast: jest.fn() }));
jest.mock("@/ui/ConfirmDialog", () => ({ ConfirmDialog: jest.fn() }));
jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("@/duplicates/api", () => ({
  getDuplicates: jest.fn(),
  deleteDuplicates: jest.fn(),
}));
jest.mock("@/files/hooks", () => ({ useWorkspaces: () => ({ data: [{ id: "w1" }] }) }));

const mockGet = getDuplicates as jest.MockedFunction<typeof getDuplicates>;
const mockDelete = deleteDuplicates as jest.MockedFunction<typeof deleteDuplicates>;
const mockDialog = ConfirmDialog as jest.MockedFunction<typeof ConfirmDialog>;
const { ConfirmDialog: RealDialog } = jest.requireActual("@/ui/ConfirmDialog") as { ConfirmDialog: typeof ConfirmDialog };

function group(hash: string, size: number, ids: string[]) {
  return {
    content_hash: hash, size_bytes: size, count: ids.length,
    wasted_bytes: (ids.length - 1) * size,
    files: ids.map((id, i) => ({
      id, name: `${hash}.png`, folder_id: null, folder_path: `Folder ${i}`,
      created_at: 1_700_000_000 - i, uploaded_by: "u1", uploader_name: "Ada",
      mime_type: "image/png", extension: ".png",
    })),
  };
}

const RESPONSE = {
  groups: [group("a", 100, ["a1", "a2", "a3"]), group("b", 50, ["b1", "b2"])],
  total_groups: 2,
  total_wasted_bytes: 250,
  pending: 0,
};

function renderScreen() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={qc}>
      <DuplicatesScreen />
    </QueryClientProvider>,
  );
  return qc;
}

/** A busy machine can hold the re-render back for longer than waitFor's one second. */
const SLOW = { timeout: 10_000 };

beforeEach(() => {
  jest.clearAllMocks();
  mockDialog.mockImplementation(RealDialog);
  mockGet.mockResolvedValue(RESPONSE as any);
  mockDelete.mockResolvedValue({ deleted: 1, total: 1 });
});

describe("duplicates screen", () => {
  it("lists the groups and their copies", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-group-a")).toBeTruthy());
    expect(screen.getByTestId("dup-file-a1")).toBeTruthy();
    expect(screen.getByTestId("dup-file-b2")).toBeTruthy();
  });

  it("marks the newest copy, which is the one All-but-newest keeps", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-newest-a1")).toBeTruthy());
    expect(screen.queryByTestId("dup-newest-a2")).toBeNull();
  });

  it("says so when the endpoint's 100-group cap is hiding the rest", async () => {
    // The header counts ALL the groups, the list only ever holds the largest
    // 100 - so without this the screen claims 340 and then simply runs out.
    mockGet.mockResolvedValue({ ...RESPONSE, total_groups: 340 } as any);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("duplicates-truncated")).toBeTruthy());
    expect(screen.getByTestId("duplicates-truncated")).toHaveTextContent(
      /Showing the 2 largest groups of 340/,
    );
  });

  it("says nothing about truncation when the whole set is on screen", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-group-a")).toBeTruthy());
    expect(screen.queryByTestId("duplicates-truncated")).toBeNull();
  });

  it("celebrates having none rather than showing a blank screen", async () => {
    mockGet.mockResolvedValue({ groups: [], total_groups: 0, total_wasted_bytes: 0, pending: 0 } as any);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("duplicates-empty")).toBeTruthy());
  });

  it("distinguishes a failed check from a clean one", async () => {
    mockGet.mockRejectedValue(new Error("offline"));
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("duplicates-error")).toBeTruthy());
    expect(screen.queryByTestId("duplicates-empty")).toBeNull();
    expect(screen.getByTestId("duplicates-retry")).toBeTruthy();
  });

  it("says when the scan is incomplete, so a short list is not mistaken for the answer", async () => {
    mockGet.mockResolvedValue({ ...RESPONSE, pending: 12 } as any);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("duplicates-scanning")).toBeTruthy());
  });

  it("hides the action bar until something is selected", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-group-a")).toBeTruthy());
    expect(screen.queryByTestId("duplicates-delete")).toBeNull();
  });

  it("selects a copy and offers to trash it", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    expect(screen.getByTestId("duplicates-delete")).toBeTruthy();
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("w1", ["a2"]));
  });

  it("selects every copy but the newest in one tap", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("duplicates-select-all-but-newest")).toBeTruthy());
    fireEvent.press(screen.getByTestId("duplicates-select-all-but-newest"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("w1", ["a2", "a3", "b2"]));
  });

  it("warns in the confirmation when no copy would be left", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-b1")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dup-file-b1"));
    fireEvent.press(screen.getByTestId("dup-file-b2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    expect(screen.getByText(/no copy will be left/i)).toBeTruthy();
  });

  it("does not warn when one copy survives", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-b2")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dup-file-b2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    expect(screen.queryByText(/no copy will be left/i)).toBeNull();
  });

  it("deselects on a second tap", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    expect(screen.queryByTestId("duplicates-delete")).toBeNull();
  });

  it("clears a selection without deleting anything", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy());
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("duplicates-clear"));
    expect(screen.queryByTestId("duplicates-delete")).toBeNull();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("says how many of the selected copies went when some did not", async () => {
    mockDelete.mockResolvedValue({ deleted: 1, total: 2 });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("dup-file-a3"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Moved 1 of 2 to trash"), SLOW);
    expect(screen.queryByTestId("duplicates-delete")).toBeNull();
  });

  it("never says moved when the server moved nothing", async () => {
    mockDelete.mockResolvedValue({ deleted: 0, total: 1 });
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Could not move those to trash", "error"), SLOW);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("leaves out a selected copy that is no longer in the list", async () => {
    const qc = renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-b2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("duplicates-select-all-but-newest"));
    // b1 was trashed on another device: b2 is the only copy left, and no duplicate any more.
    mockGet.mockResolvedValue({ ...RESPONSE, groups: [RESPONSE.groups[0]], total_groups: 1 } as any);
    void qc.invalidateQueries();
    await waitForElementToBeRemoved(() => screen.queryByTestId("dup-file-b2"), SLOW);
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    expect(screen.getByText("Move 2 files to trash?")).toBeTruthy();
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("w1", ["a2", "a3"]), SLOW);
  });

  it("asks again, with the warning, when the copy that was to stay has gone meanwhile", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("dup-file-a3"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    expect(screen.queryByText(/no copy will be left/i)).toBeNull();
    mockGet.mockResolvedValue({ ...RESPONSE, groups: [group("a", 100, ["a2", "a3"])], total_groups: 1 } as any);
    fireEvent.press(screen.getByTestId("confirm"));
    // The dialog comes back once it has faded out, which takes a moment.
    await waitFor(() => expect(screen.getByText(/no copy will be left/i)).toBeTruthy(), SLOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    // The person reads it, and may still want it.
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith("w1", ["a2", "a3"]), SLOW);
  });

  it("sends nothing, and says so, when nothing of the selection is left", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-b2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-b2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    mockGet.mockResolvedValue({ ...RESPONSE, groups: [RESPONSE.groups[0]], total_groups: 1 } as any);
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Could not move those to trash", "error"), SLOW);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.queryByTestId("duplicates-delete")).toBeNull();
  });

  it("starts nothing on a second tap while the dialog fades out", async () => {
    // iOS keeps the dialog and its buttons up until the fade-out has finished.
    mockDialog.mockImplementation((p) => <RealDialog {...p} visible />);
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-a2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    fireEvent.press(screen.getByTestId("confirm"));
    // The copy is gone for a second run, which would call that a failure.
    mockDelete.mockResolvedValue({ deleted: 0, total: 1 });
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(toast).toHaveBeenCalled(), SLOW);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it("sends nothing while the list cannot be read, and keeps the selection", async () => {
    renderScreen();
    await waitFor(() => expect(screen.getByTestId("dup-file-b2")).toBeTruthy(), SLOW);
    fireEvent.press(screen.getByTestId("dup-file-b2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    mockGet.mockRejectedValueOnce(new Error("Network request failed"));
    fireEvent.press(screen.getByTestId("confirm"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Network request failed", "error"), SLOW);
    expect(mockDelete).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("duplicates-delete")).toBeTruthy(), SLOW);
  });
});

/** The screen with a2 and a3 selected and the question open; from then on the clock only moves when told to. */
async function openQuestion() {
  renderScreen();
  await waitFor(() => expect(screen.getByTestId("dup-file-a2")).toBeTruthy(), SLOW);
  fireEvent.press(screen.getByTestId("dup-file-a2"));
  fireEvent.press(screen.getByTestId("dup-file-a3"));
  fireEvent.press(screen.getByTestId("duplicates-delete"));
  jest.useFakeTimers();
}
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** From now on every list takes this long. */
const listTakes = (ms: number, list: object = RESPONSE) =>
  mockGet.mockImplementation(async () => { await new Promise((r) => setTimeout(r, ms)); return list as never; });
/** The list once the newest copy of group a is in the trash. */
const WITHOUT_A1 = { ...RESPONSE, groups: [group("a", 100, ["a2", "a3"])], total_groups: 1 };
/** A tap where the confirm button is at this moment, if it is there. */
const tapConfirm = () => { const button = screen.queryByTestId("confirm"); if (button) fireEvent.press(button); };

describe("duplicates screen, a question that takes the place of another one", () => {
  // Android shows it again at once, under the finger. iOS waits for the fade-out.
  let os: { restore: () => void };
  beforeEach(() => { os = jest.replaceProperty(Platform, "OS", "android"); });
  afterEach(() => { os.restore(); jest.useRealTimers(); });

  it.each([[60, 150], [100, 250], [250, 200], [20, 500]])(
    "a double tap does not answer it (list after %i ms, second tap after %i ms)",
    async (listMs, gapMs) => {
      await openQuestion();
      listTakes(listMs, WITHOUT_A1);
      tapConfirm();
      await wait(gapMs);
      tapConfirm();
      await wait(1000);
      expect(mockDelete).not.toHaveBeenCalled();
      expect(screen.getByText(/no copy will be left/i)).toBeTruthy();
      // Read by now, and answered.
      tapConfirm();
      await wait(1000);
      expect(mockDelete.mock.calls).toEqual([["w1", ["a2", "a3"]]]);
    },
  );

  it("nor does a second tap that lands on Cancel", async () => {
    await openQuestion();
    listTakes(60, WITHOUT_A1);
    tapConfirm();
    await wait(150);
    fireEvent.press(screen.getByText("Cancel"));
    await wait(1000);
    expect(screen.getByText(/no copy will be left/i)).toBeTruthy();
    fireEvent.press(screen.getByText("Cancel"));
    await wait(1000);
    expect(screen.queryByTestId("confirm")).toBeNull();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("two taps before the screen has redrawn are one request and one message", async () => {
    await openQuestion();
    const { onConfirm } = mockDialog.mock.lastCall![0];
    mockDelete.mockResolvedValueOnce({ deleted: 2, total: 2 });
    // The copies are gone for a second run, which would call that a failure.
    mockDelete.mockResolvedValue({ deleted: 0, total: 2 });
    act(() => { onConfirm(); onConfirm(); });
    await wait(1000);
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 2 to trash"]]);
    // And the next question can be answered again.
    fireEvent.press(screen.getByTestId("dup-file-b2"));
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    tapConfirm();
    await wait(1000);
    expect(mockDelete).toHaveBeenCalledTimes(2);
  });
});

describe("duplicates screen, the check before the files go", () => {
  afterEach(() => { jest.useRealTimers(); });
  const UNREACHABLE = ["dosya.dev is not answering. Check your connection and try again.", "error"];

  it("gives up when no list comes, says so, and sends nothing when it comes after all", async () => {
    await openQuestion();
    let answer = () => {};
    let signal: AbortSignal | undefined;
    mockGet.mockImplementation((_ws: string, s?: AbortSignal) => {
      signal ??= s;
      return new Promise((resolve) => { const before = answer; answer = () => { before(); resolve(RESPONSE as never); }; });
    });
    tapConfirm();
    await wait(14_000);
    expect(toast).not.toHaveBeenCalled();
    await wait(2_000);
    expect((toast as jest.Mock).mock.calls).toEqual([UNREACHABLE]);
    expect(signal?.aborted).toBe(true);
    answer();
    await wait(1000);
    expect(mockDelete).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledTimes(1);
    // The selection is still there, to try again.
    mockGet.mockResolvedValue(RESPONSE as never);
    fireEvent.press(screen.getByTestId("duplicates-delete"));
    tapConfirm();
    await wait(1000);
    expect(mockDelete.mock.calls).toEqual([["w1", ["a2", "a3"]]]);
  });

  it("a slow list is waited for", async () => {
    await openQuestion();
    listTakes(12_000);
    mockDelete.mockResolvedValue({ deleted: 2, total: 2 });
    tapConfirm();
    await wait(12_500);
    expect(mockDelete.mock.calls).toEqual([["w1", ["a2", "a3"]]]);
    await wait(10_000);
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 2 to trash"]]);
  });

  it.each(["ios", "android"] as const)("says that nothing was moved when the screen was left meanwhile and there is another question to ask (%s)", async (name) => {
    const os = jest.replaceProperty(Platform, "OS", name);
    await openQuestion();
    listTakes(100, WITHOUT_A1);
    tapConfirm();
    screen.unmount();
    await wait(2000);
    os.restore();
    expect(mockDelete).not.toHaveBeenCalled();
    expect((toast as jest.Mock).mock.calls).toEqual([["Could not move those to trash", "error"]]);
  });

  it("moves what was confirmed when the screen was left meanwhile, and says so", async () => {
    await openQuestion();
    listTakes(100);
    mockDelete.mockResolvedValue({ deleted: 2, total: 2 });
    tapConfirm();
    screen.unmount();
    await wait(1000);
    expect(mockDelete.mock.calls).toEqual([["w1", ["a2", "a3"]]]);
    expect((toast as jest.Mock).mock.calls).toEqual([["Moved 2 to trash"]]);
  });

  it("says that the server cannot be reached when the screen was left and no list comes", async () => {
    await openQuestion();
    listTakes(60_000);
    tapConfirm();
    screen.unmount();
    await wait(16_000);
    expect((toast as jest.Mock).mock.calls).toEqual([UNREACHABLE]);
    expect(mockDelete).not.toHaveBeenCalled();
  });
});
