/**
 * "Send by email" when the mail to one of several people could not be sent.
 * The link is made and the others have it, so the server answers without an
 * error and lists the addresses that failed.
 */
import { Alert } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useToastStore } from "@/ui/toastStore";
import { CreateShareSheet, type ShareTarget } from "./CreateShareSheet";
import * as hooks from "./hooks";

jest.mock("react-native-qrcode-svg", () => () => null);

const FILE: ShareTarget = { kind: "file", id: "f1", name: "beach.jpg", sizeBytes: 2048, extension: "jpg" };
const FOLDER: ShareTarget = { kind: "folder", id: "fld1", name: "Trip", itemCount: 4 };
const NOT_REACHED = "Sent to 1 of 2. Could not reach: b@example.test.";

/** Mails a link to two people while the server answers with `mails`; returns what was called. */
async function send(target: ShareTarget, mails: Record<string, unknown>) {
  const calls: string[] = [];
  globalThis.fetch = jest.fn(async (url: string) => {
    calls.push(String(url).replace(/^https?:\/\/[^/]+/, ""));
    return { status: 201, ok: true, headers: new Headers(), json: async () => ({ ok: true, share_url: "https://dosya.dev/s/tok", access_mode: "public", ...mails }) };
  }) as never;
  const onClose = jest.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  render(<QueryClientProvider client={client}><CreateShareSheet visible target={target} onClose={onClose} /></QueryClientProvider>);
  fireEvent.press(screen.getByTestId("tab-email"));
  fireEvent.changeText(screen.getByTestId("email-input"), "a@example.test, b@example.test");
  fireEvent(screen.getByTestId("email-input"), "submitEditing");
  fireEvent.press(screen.getByTestId("send-email"));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  return calls;
}

let dialog: jest.SpyInstance;
beforeEach(() => {
  jest.restoreAllMocks();
  dialog = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(hooks, "useFolderShareExclusions").mockReturnValue({ data: undefined } as never);
  jest.spyOn(hooks, "useWorkspaceShareDefault").mockReturnValue({ data: undefined } as never);
  jest.spyOn(hooks, "useIsFreePlan").mockReturnValue(false);
  // The app shell is up, so a plain confirmation slides in and leaves by itself.
  act(() => useToastStore.setState({ hosts: 1, current: null }));
});
afterEach(() => act(() => useToastStore.setState({ hosts: 0, current: null })));

describe("an address the mail could not be sent to", () => {
  it.each([["file", FILE, "/api/files/f1/share-email"], ["folder", FOLDER, "/api/folders/fld1/share-email"]] as const)(
    "is named in a dialog that stays, for a %s",
    async (_, target, path) => {
      expect(await send(target, { sent: 1, failed: ["b@example.test"] })).toEqual([path]);
      expect(dialog.mock.calls.map((c) => c[1])).toEqual([NOT_REACHED]);
      expect(useToastStore.getState().current).toBeNull();
    },
  );
});

describe("when everybody was reached", () => {
  it.each([["none failed", { sent: 2, failed: [] }], ["a server that does not say", {}]])("the short confirmation is shown (%s)", async (_, mails) => {
    await send(FILE, mails);
    expect(useToastStore.getState().current?.message).toBe("Email sent");
    expect(dialog).not.toHaveBeenCalled();
  });
});
