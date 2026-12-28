const mockCreate = jest.fn((..._a: unknown[]) => ({ uploadAsync: async () => ({ status: 200, body: "{}", headers: {} }), cancelAsync: async () => {} }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/", documentDirectory: "file:///docs/",
  FileSystemUploadType: { BINARY_CONTENT: 0 }, FileSystemSessionType: { BACKGROUND: 0, FOREGROUND: 1 },
  getInfoAsync: jest.fn(async () => ({ exists: true })), createUploadTask: (...a: unknown[]) => mockCreate(...a),
}));
jest.mock("@/auth/authStore", () => ({ getAccessToken: () => null, refreshSession: jest.fn() }));

import * as FileSystem from "expo-file-system/legacy";
import { putFile } from "./putFile";

const optionsOf = (n: number) => mockCreate.mock.calls[n][2] as Record<string, unknown>;

it("names no session of its own, so the system's background session stays the default", async () => {
  await putFile("https://s.test/a", "file:///cache/a", { headers: {} });
  expect(optionsOf(0)).not.toHaveProperty("sessionType");
});

it("passes on the session a caller asks for", async () => {
  mockCreate.mockClear();
  await putFile("https://s.test/a", "file:///cache/a", { headers: {}, sessionType: FileSystem.FileSystemSessionType.FOREGROUND });
  expect(optionsOf(0)).toMatchObject({ sessionType: FileSystem.FileSystemSessionType.FOREGROUND });
});
