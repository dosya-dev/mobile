import { act, renderHook } from "@testing-library/react-native";
import { useSurvey } from "./useSurvey";
import { useUploadStore } from "@/upload/store";
import { useBackupRun } from "@/backup/runState";

const mockFetchSurvey = jest.fn();
const mockMarkShown = jest.fn();
const mockAnswerSurvey = jest.fn();
const mockSkipSurvey = jest.fn();
jest.mock("./api", () => ({
  fetchSurvey: (...a: unknown[]) => mockFetchSurvey(...a),
  markShown: (...a: unknown[]) => mockMarkShown(...a),
  answerSurvey: (...a: unknown[]) => mockAnswerSurvey(...a),
  skipSurvey: (...a: unknown[]) => mockSkipSurvey(...a),
}));

let mockMe: { features?: { feedback?: boolean } } | undefined;
jest.mock("@/profile/hooks", () => ({ useMe: () => ({ data: mockMe }) }));

const mockStore = new Map<string, string>();
const mockGetItem = jest.fn(async (k: string) => mockStore.get(k) ?? null);
const mockSetItem = jest.fn(async (k: string, v: string) => { mockStore.set(k, v); });
jest.mock("@/lib/keychain", () => ({
  getItem: (k: string) => mockGetItem(k),
  setItem: (k: string, v: string) => mockSetItem(k, v),
}));

let mockFocused = true;
jest.mock("@react-navigation/native", () => ({ useIsFocused: () => mockFocused }));

const SURVEY = { id: "s1", questions: [{ id: "q1", type: "score" as const, prompt: "How likely?" }] };
const HOUR = 3_600_000;
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };
const tick = async (ms: number) => { await act(async () => { jest.advanceTimersByTime(ms); }); await flush(); };

beforeEach(() => {
  jest.useFakeTimers();
  mockStore.clear();
  mockMe = { features: { feedback: true } };
  mockFocused = true;
  mockFetchSurvey.mockReset().mockResolvedValue(SURVEY);
  mockMarkShown.mockReset().mockResolvedValue(true);
  mockAnswerSurvey.mockReset().mockResolvedValue(undefined);
  mockSkipSurvey.mockReset().mockResolvedValue(undefined);
  mockGetItem.mockClear();
  mockSetItem.mockClear();
  useUploadStore.setState({ items: [] });
  useBackupRun.setState({ phase: "idle", backgroundJobs: 0 });
});
afterEach(() => { jest.useRealTimers(); });

it("asks for a survey once on launch and stamps lastFetch only after the response", async () => {
  const now = 1_000_000_000;
  renderHook(() => useSurvey({ now: () => now }));
  await flush();
  expect(mockFetchSurvey).toHaveBeenCalledTimes(1);
  expect(mockStore.get("dosya.survey.lastFetch")).toBe(String(now));
});

it("does not ask again within 6 h, asks again after", async () => {
  const now = 1_000_000_000;
  mockStore.set("dosya.survey.lastFetch", String(now - 6 * HOUR + 1000));
  renderHook(() => useSurvey({ now: () => now }));
  await flush();
  expect(mockFetchSurvey).not.toHaveBeenCalled();

  mockStore.set("dosya.survey.lastFetch", String(now - 6 * HOUR - 1000));
  renderHook(() => useSurvey({ now: () => now }));
  await flush();
  expect(mockFetchSurvey).toHaveBeenCalledTimes(1);
});

it("leaves lastFetch unset when the request fails, so the next launch retries", async () => {
  mockFetchSurvey.mockRejectedValue(new Error("offline"));
  renderHook(() => useSurvey());
  await flush();
  expect(mockStore.has("dosya.survey.lastFetch")).toBe(false);
});

it("swallows storage errors and still asks", async () => {
  mockGetItem.mockRejectedValueOnce(new Error("keychain locked"));
  mockSetItem.mockRejectedValueOnce(new Error("keychain locked"));
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  expect(mockFetchSurvey).toHaveBeenCalledTimes(1);
  expect(result.current.survey).toEqual(SURVEY);
});

it("asks nothing when the account has feedback turned off or the user is not loaded", async () => {
  mockMe = { features: { feedback: false } };
  renderHook(() => useSurvey());
  mockMe = undefined;
  renderHook(() => useSurvey());
  await flush();
  expect(mockFetchSurvey).not.toHaveBeenCalled();
});

it("shows after the idle wait, and only after the API confirms shown", async () => {
  const { result } = renderHook(() => useSurvey({ idleMs: 20_000 }));
  await flush();
  expect(result.current.survey).toBeNull();
  await tick(19_000);
  expect(mockMarkShown).not.toHaveBeenCalled();
  await tick(1_000);
  expect(mockMarkShown).toHaveBeenCalledWith("s1");
  expect(result.current.survey).toEqual(SURVEY);
});

it("shows nothing when shown comes back false", async () => {
  mockMarkShown.mockResolvedValue(false);
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  expect(result.current.survey).toBeNull();
});

it("waits while an upload or a backup runs, and restarts the idle wait afterwards", async () => {
  useUploadStore.setState({ items: [{ id: "u1", status: "uploading" } as never] });
  const { result } = renderHook(() => useSurvey({ idleMs: 1000 }));
  await flush();
  await tick(5000);
  expect(result.current.survey).toBeNull();
  act(() => { useUploadStore.setState({ items: [] }); });
  await tick(999);
  expect(result.current.survey).toBeNull();
  await tick(1);
  expect(result.current.survey).toEqual(SURVEY);
});

it("waits while a backup is scanning or uploading", async () => {
  useBackupRun.setState({ phase: "scanning" });
  const { result } = renderHook(() => useSurvey({ idleMs: 1000 }));
  await flush();
  await tick(5000);
  expect(result.current.survey).toBeNull();
  act(() => { useBackupRun.setState({ phase: "idle" }); });
  await tick(1000);
  expect(result.current.survey).toEqual(SURVEY);
});

it("waits while the Files tab is not the screen in front", async () => {
  mockFocused = false;
  const { result } = renderHook(() => useSurvey({ idleMs: 1000 }));
  await flush();
  await tick(5000);
  expect(result.current.survey).toBeNull();
});

it("shows nothing while the PIN lock is up: the gate unmounts the app, so the wait never completes", async () => {
  const { unmount } = renderHook(() => useSurvey({ idleMs: 1000 }));
  await flush();
  await tick(500);
  unmount(); // what AppLockGate does when it locks
  await tick(5000);
  expect(mockMarkShown).not.toHaveBeenCalled();
});

it("shows at most one survey per session", async () => {
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  await act(async () => { await result.current.onSkip(); });
  await tick(1000);
  expect(mockFetchSurvey).toHaveBeenCalledTimes(1);
  expect(result.current.survey).toBeNull();
});

it("Skip calls skip and closes the sheet at once", async () => {
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  await act(async () => { await result.current.onSkip(); });
  expect(mockSkipSurvey).toHaveBeenCalledWith("s1");
  expect(mockAnswerSurvey).not.toHaveBeenCalled();
  expect(result.current.survey).toBeNull();
});

it("skipping part-way sends the answers already given, then skips", async () => {
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  await act(async () => { await result.current.onSkip([{ question_id: "q1", score: 8 }]); });
  expect(mockAnswerSurvey).toHaveBeenCalledWith("s1", [{ question_id: "q1", score: 8 }]);
  expect(mockSkipSurvey).toHaveBeenCalledWith("s1");
});

it("answering sends the answers and closes; a failed send is ignored", async () => {
  mockAnswerSurvey.mockRejectedValue(new Error("500"));
  const { result } = renderHook(() => useSurvey({ idleMs: 100 }));
  await flush();
  await tick(100);
  await act(async () => { await result.current.onAnswer([{ question_id: "q1", score: 9 }]); });
  expect(mockAnswerSurvey).toHaveBeenCalledWith("s1", [{ question_id: "q1", score: 9 }]);
  expect(result.current.survey).toBeNull();
});
