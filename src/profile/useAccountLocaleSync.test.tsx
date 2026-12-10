import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mockUpdateLanguage = jest.fn(async (_l: string) => {});
const mockGetMe = jest.fn();
jest.mock("./api", () => ({
  getMe: () => mockGetMe(),
  get2faStatus: jest.fn(),
  getSessions: jest.fn(),
  getPasskeys: jest.fn(),
  updateLanguage: (l: string) => mockUpdateLanguage(l),
}));

let mockLocale = "en";
jest.mock("@/lib/i18n", () => ({ useLocale: () => ({ locale: mockLocale, preference: "device", setPreference: jest.fn() }) }));
jest.mock("@/theme/themeStore", () => ({ useAppearance: () => jest.fn() }));

import { useAccountLocaleSync } from "./hooks";

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }
  return Wrapper;
}

beforeEach(() => {
  mockUpdateLanguage.mockClear();
  mockGetMe.mockReset();
});

it("saves the app language when the account has another one", async () => {
  mockLocale = "de";
  mockGetMe.mockResolvedValue({ id: "u1", preferred_language: "en" });
  renderHook(() => useAccountLocaleSync(), { wrapper: wrapper() });
  await waitFor(() => expect(mockUpdateLanguage).toHaveBeenCalledWith("de"));
  expect(mockUpdateLanguage).toHaveBeenCalledTimes(1);
});

it("sends nothing when the account already has it", async () => {
  mockLocale = "ja";
  mockGetMe.mockResolvedValue({ id: "u1", preferred_language: "ja" });
  renderHook(() => useAccountLocaleSync(), { wrapper: wrapper() });
  await waitFor(() => expect(mockGetMe).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(mockUpdateLanguage).not.toHaveBeenCalled();
});

it("sends nothing while signed out", async () => {
  mockLocale = "fr";
  mockGetMe.mockRejectedValue(new Error("401"));
  renderHook(() => useAccountLocaleSync(), { wrapper: wrapper() });
  await waitFor(() => expect(mockGetMe).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(mockUpdateLanguage).not.toHaveBeenCalled();
});
