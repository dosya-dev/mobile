const store: Record<string, string> = {};
jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 1,
  setItemAsync: jest.fn(async (k: string, v: string) => { store[k] = v; }),
  getItemAsync: jest.fn(async (k: string) => (k in store ? store[k] : null)),
  deleteItemAsync: jest.fn(async (k: string) => { delete store[k]; }),
}));
const mockReview = { available: true };
jest.mock("expo-store-review", () => ({
  isAvailableAsync: jest.fn(async () => mockReview.available),
  requestReview: jest.fn(async () => {}),
}));

import * as StoreReview from "expo-store-review";
import { noteBackupSuccess, REVIEW_PROMPT_KEY, REVIEW_MIN_SUCCESSES, REVIEW_COOLDOWN_MS } from "./reviewPrompt";

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  mockReview.available = true;
  (StoreReview.requestReview as jest.Mock).mockClear();
});

describe("noteBackupSuccess", () => {
  it("does not ask on the first clean backup", async () => {
    expect(await noteBackupSuccess(1_000)).toBe(false);
    expect(StoreReview.requestReview).not.toHaveBeenCalled();
  });

  it("asks once the backup has finished cleanly enough times", async () => {
    for (let i = 1; i < REVIEW_MIN_SUCCESSES; i++) await noteBackupSuccess(i);
    expect(await noteBackupSuccess(5_000)).toBe(true);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);
  });

  it("stays quiet inside the cooldown and asks again after it", async () => {
    for (let i = 0; i < REVIEW_MIN_SUCCESSES; i++) await noteBackupSuccess(0);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);

    expect(await noteBackupSuccess(30 * DAY)).toBe(false);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(1);

    expect(await noteBackupSuccess(REVIEW_COOLDOWN_MS + DAY)).toBe(true);
    expect(StoreReview.requestReview).toHaveBeenCalledTimes(2);
  });

  it("keeps counting but does not ask where the store sheet is unavailable", async () => {
    mockReview.available = false;
    for (let i = 0; i < REVIEW_MIN_SUCCESSES + 1; i++) expect(await noteBackupSuccess(i)).toBe(false);
    expect(StoreReview.requestReview).not.toHaveBeenCalled();
    expect(JSON.parse(store[REVIEW_PROMPT_KEY]).successes).toBe(REVIEW_MIN_SUCCESSES + 1);
  });

  it("survives a corrupt entry and a failing store sheet", async () => {
    store[REVIEW_PROMPT_KEY] = "not json";
    expect(await noteBackupSuccess(1)).toBe(false);
    (StoreReview.requestReview as jest.Mock).mockRejectedValueOnce(new Error("no sheet"));
    for (let i = 1; i < REVIEW_MIN_SUCCESSES; i++) await expect(noteBackupSuccess(2)).resolves.toBeDefined();
  });
});
