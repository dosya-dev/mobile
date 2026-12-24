import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StrictMode } from "react";
import { Keyboard, Platform, StyleSheet } from "react-native";
import SupportChatScreen from "./support-chat";
import { ApiError } from "@/api";
import { useAuthStore } from "@/auth/authStore";
import type { ClientEvent } from "@/support-chat/client";
import { __setClientFactory, useSupportChat } from "@/support-chat/store";
import type { Conversation, ServerFrame } from "@/support-chat/types";

const mockUpload = jest.fn();
jest.mock("@/support-chat/api", () => ({
  ...jest.requireActual("@/support-chat/api"),
  uploadChatImages: (...a: unknown[]) => mockUpload(...a),
}));
const mockPick = jest.fn();
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: (...a: unknown[]) => mockPick(...a),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: "compatible" },
}));
jest.mock("expo-file-system/legacy", () => ({ getInfoAsync: async () => ({ exists: true, size: 1000 }) }));
const mockToast = jest.fn();
jest.mock("@/ui/toast", () => ({ toast: (...a: unknown[]) => mockToast(...a) }));

jest.mock("expo-router", () => ({ Stack: { Screen: () => null } }));
jest.mock("react-native-safe-area-context", () => {
  const { View } = jest.requireActual("react-native");
  return { SafeAreaView: View, useSafeAreaInsets: () => ({ top: 0, bottom: 20, left: 0, right: 0 }) };
});

type Listener = (e: { endCoordinates: { height: number } }) => void;
const listeners: Record<string, Listener> = {};

beforeEach(() => {
  jest.spyOn(Keyboard, "addListener").mockImplementation(((name: string, fn: Listener) => {
    listeners[name] = fn;
    return { remove: () => { delete listeners[name]; } };
  }) as never);
  __setClientFactory(() => ({ connect() {}, close() {}, send() {}, sendMessage: () => "m", discard() {} }) as never);
  useSupportChat.getState().__reset();
});
afterEach(() => { __setClientFactory(null); jest.restoreAllMocks(); });

const lift = () => StyleSheet.flatten(screen.getByTestId("support-chat-body").props.style).paddingBottom;

describe("SupportChatScreen", () => {
  const openAndClose = (expected: number) => {
    render(<SupportChatScreen />);
    expect(screen.getByTestId("support-chat-input")).toBeTruthy();
    expect(lift()).toBe(0);
    const show = listeners.keyboardDidShow ?? listeners.keyboardWillShow;
    const hide = listeners.keyboardDidHide ?? listeners.keyboardWillHide;
    act(() => show({ endCoordinates: { height: 300 } }));
    expect(lift()).toBe(expected);
    act(() => hide({ endCoordinates: { height: 0 } }));
    expect(lift()).toBe(0);
  };

  it("on Android lifts the composer by the full reported height (it already excludes the navigation bar)", () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "android", configurable: true });
    try { openAndClose(300); } finally { Object.defineProperty(Platform, "OS", { value: os, configurable: true }); }
  });

  it("on iOS takes the bottom safe-area inset off the keyboard height", () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    try { openAndClose(280); } finally { Object.defineProperty(Platform, "OS", { value: os, configurable: true }); }
  });

  const conv = (over: Record<string, unknown> = {}) => ({ id: "c1", status: "answered", persona: null, ended_by: null, ended_at: null, rating: null, started_at: 1, ...over });
  const msg = (over: Record<string, unknown> = {}) => ({
    id: "m1", chat_id: "c1", author_type: "staff", author_id: "s", author_name: "Ada", kind: "text",
    persona_id: null, body: "hello", meta: null, attachments: [], created_at: Math.floor(Date.now() / 1000), ...over,
  });
  const ADA = { id: "p1", name: "Ada", avatar_url: null };
  // The screen calls showChat(true) on mount; set state after that so it is not cleared.
  const mountWith = (state: Record<string, unknown>) => {
    render(<SupportChatScreen />);
    act(() => { useSupportChat.setState(state as never); });
  };

  it("an end while the screen shows keeps the thread with the rating ask and Start", () => {
    mountWith({ conversation: conv(), persona: ADA, messages: [msg()] });
    act(() => {
      useSupportChat.setState({ conversation: conv({ status: "ended", ended_by: "user", ended_at: Math.floor(Date.now() / 1000) }), justEnded: true } as never);
    });
    expect(screen.getByTestId("support-chat-thread")).toBeTruthy();
    expect(screen.getByText("How was your chat with Ada?")).toBeTruthy();
    expect(screen.getByTestId("support-chat-start")).toBeTruthy();
    expect(screen.queryByTestId("support-chat-input")).toBeNull();
  });

  it("Skip hides the rating ask and keeps Start", () => {
    const skip = jest.fn(() => useSupportChat.setState({ ratingSkipped: true }));
    mountWith({ conversation: conv({ status: "ended", ended_by: "user", ended_at: Math.floor(Date.now() / 1000) }), persona: ADA, justEnded: true, skipRating: skip, messages: [msg()] });
    fireEvent.press(screen.getByTestId("support-chat-rating-skip"));
    expect(skip).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("support-chat-rating")).toBeNull();
    expect(screen.getByTestId("support-chat-start")).toBeTruthy();
  });

  it("reopening after an ended conversation shows a new chat with the composer, not the rating", () => {
    mountWith({ conversation: conv({ status: "ended", ended_by: "staff", ended_at: 1 }), persona: ADA, messages: [msg()] });
    expect(screen.getByTestId("support-chat-new")).toBeTruthy();
    expect(screen.getByText("How can we help?")).toBeTruthy();
    expect(screen.getByText("Ask anything about your files, plan or apps.")).toBeTruthy();
    expect(screen.queryByTestId("support-chat-thread")).toBeNull();
    expect(screen.queryByTestId("support-chat-rating")).toBeNull();
    expect(screen.queryByTestId("support-chat-end")).toBeNull();
    expect(screen.getByTestId("support-chat-input")).toBeTruthy();
  });

  it("a first visit with nothing said shows the new-chat screen; a staff typing shows the thread", () => {
    mountWith({ conversation: conv(), messages: [] });
    expect(screen.getByTestId("support-chat-new")).toBeTruthy();
    act(() => { useSupportChat.setState({ typing: true } as never); });
    expect(screen.queryByTestId("support-chat-new")).toBeNull();
    expect(screen.getByTestId("support-chat-thread")).toBeTruthy();
  });

  it("explains the daily conversation cap on the new-chat screen", () => {
    mountWith({ conversation: conv({ status: "ended", ended_at: 1 }), lastError: "too_many_conversations" });
    expect(screen.getByText("You've started a lot of conversations today. Try again tomorrow.")).toBeTruthy();
  });
});

const sent: { body: string; ids?: string[] }[] = [];
let emit: (e: ClientEvent) => void;

/** The screen with the real store behind it, on a connection the test answers for. */
const connection = () => {
  sent.length = 0;
  mockUpload.mockReset();
  mockPick.mockReset();
  mockToast.mockReset();
  __setClientFactory((onEvent) => {
    emit = onEvent;
    return {
      connect() {}, close() {}, send() {}, discard() {},
      sendMessage: (body: string, ids?: string[], id = "") => { sent.push(ids ? { body, ids } : { body }); return id; },
    };
  });
};

const open = (el = <SupportChatScreen />) => {
  const view = render(el);
  act(() => emit({ type: "state", state: "online" }));
  return view;
};
const picked = (...names: string[]) => ({ canceled: false, assets: names.map((n) => ({ uri: `file:///${n}`, fileName: n, mimeType: "image/png" })) });
const attach = async (...names: string[]) => {
  mockPick.mockResolvedValueOnce(picked(...names));
  await act(async () => { fireEvent.press(screen.getByTestId("support-chat-attach")); });
};
const write = (text: string) => fireEvent.changeText(screen.getByTestId("support-chat-input"), text);
const send = async () => { await act(async () => { fireEvent.press(screen.getByTestId("support-chat-send")); }); };
const box = () => screen.getByTestId("support-chat-input").props.value;
const attached = () => screen.queryAllByLabelText(/^Remove /).map((b) => b.props.accessibilityLabel.replace("Remove ", ""));

describe("a message that could not be sent", () => {
  const CHECK_CONNECTION = "Could not send: dosya.dev is not answering. Check your connection and try again.";
  const TRY_AGAIN = "Could not send: please try again";
  beforeEach(connection);

  it.each([
    ["too large", new ApiError("Each image must be under 5 MB", 413), "That image is over 5 MB and cannot be attached."],
    ["not an image", new ApiError("Only PNG, JPEG, WebP, and GIF images are allowed", 400), "That image type is not supported. Use PNG or JPEG."],
    ["no connection", new ApiError("Network request failed", 0), CHECK_CONNECTION],
    ["a server error", new ApiError("boom", 500), TRY_AGAIN],
  ])("comes back with its images and says why: %s", async (_name, error, said) => {
    mockUpload.mockRejectedValue(error);
    open();
    write("look at this");
    await attach("a.png", "b.png");
    await send();
    expect(box()).toBe("look at this");
    expect(attached()).toEqual(["a.png", "b.png"]);
    expect(mockToast.mock.calls).toEqual([[said, "error"]]);

    // Nothing has to be picked again: the same message goes out on the next try.
    mockUpload.mockResolvedValue([{ id: "att1" }, { id: "att2" }]);
    await send();
    expect(mockUpload.mock.calls[1][0].map((f: { name: string }) => f.name)).toEqual(["a.png", "b.png"]);
    expect(sent).toEqual([{ body: "look at this", ids: ["att1", "att2"] }]);
    expect(box()).toBe("");
    expect(attached()).toEqual([]);
  });

  it("keeps what was typed and attached meanwhile, even images still being picked", async () => {
    let fail!: (e: unknown) => void;
    let pick!: (v: unknown) => void;
    mockUpload.mockReturnValue(new Promise((_, x) => { fail = x; }));
    open();
    write("first");
    await attach("a1.png", "a2.png", "a3.png", "a4.png", "a5.png", "a6.png", "a7.png", "a8.png");
    await send();
    write("second");
    mockPick.mockReturnValueOnce(new Promise((r) => { pick = r; }));
    await act(async () => { fireEvent.press(screen.getByTestId("support-chat-attach")); });
    await act(async () => { fail(new ApiError("Network request failed", 0)); });
    await act(async () => { pick(picked("b1.png", "b2.png", "b3.png")); });
    expect(box()).toBe("first\nsecond");
    expect(attached()).toEqual(["a1.png", "a2.png", "a3.png", "a4.png", "a5.png", "a6.png", "a7.png", "a8.png", "b1.png", "b2.png", "b3.png"]);

    // A message takes ten; what is over waits in the box for the next one.
    mockUpload.mockResolvedValue([]);
    await send();
    expect(mockUpload.mock.calls[1][0]).toHaveLength(10);
    expect(attached()).toEqual(["b3.png"]);
    expect(box()).toBe("");
  });

  it("is in the box on the next visit when the screen was left while its images went up", async () => {
    mockUpload.mockReturnValue(new Promise(() => {}));
    const view = open();
    write("look");
    await attach("a.png");
    await send();
    view.unmount();
    expect(mockToast).not.toHaveBeenCalled();
    open(<StrictMode><SupportChatScreen /></StrictMode>);
    expect(box()).toBe("look");
    expect(attached()).toEqual(["a.png"]);
    expect(mockToast.mock.calls).toEqual([[TRY_AGAIN, "error"]]);
  });
});

describe("what is typed and attached but not sent", () => {
  const talk: Conversation = { id: "c1", status: "answered", persona: null, ended_by: null, ended_at: null, rating: null, started_at: 1 };
  const reply = { id: "m1", chat_id: "c1", author_type: "staff", author_id: "s", author_name: "Ada", kind: "text", persona_id: null, body: "hello", meta: null, attachments: [], created_at: 10, persona: null } as const;
  const chat = () => useSupportChat.getState();
  const frame = (f: unknown) => act(async () => emit({ type: "frame", frame: f as ServerFrame }));
  let view: ReturnType<typeof open>;

  beforeEach(async () => {
    connection();
    useAuthStore.setState({ status: "signedIn", user: { id: "u1", email: "una@dosya.dev", name: "Una", created_at: 1 } } as never);
    view = open();
    await frame({ v: 1, type: "ready", chat_id: "c1", staff_online: true, persona_online: false, conversation: talk, messages: [reply], unread: 0 });
    write("half a question");
    await attach("a.png");
  });
  afterEach(() => { useAuthStore.setState({ status: "signedOut", user: null } as never); });

  it.each([
    ["the screen is left and opened again", async () => { view.unmount(); }, async () => { open(); }],
    ["an old conversation is looked at", () => act(() => chat().viewConversation("c0")), () => act(() => chat().viewConversation(null))],
    ["support ends the conversation", () => frame({ v: 1, type: "conversation", conversation: { ...talk, status: "ended", ended_by: "staff", ended_at: Math.floor(Date.now() / 1000) } }),
      async () => { fireEvent.press(screen.getByTestId("support-chat-start")); }],
  ])("is still there when %s", async (_name, away, back) => {
    await away();
    await back();
    expect(box()).toBe("half a question");
    expect(attached()).toEqual(["a.png"]);
    expect(sent).toEqual([]);
    // Nor is it a message that failed: nothing is said about it.
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("is gone after signing out, also when the screen goes away after that", async () => {
    act(() => { useAuthStore.setState({ status: "signedOut", user: null } as never); });
    view.unmount();
    open();
    expect(box()).toBe("");
    expect(attached()).toEqual([]);
  });

  it("takes the images that were still being picked when the screen was left", async () => {
    let pick!: (v: unknown) => void;
    mockPick.mockReturnValueOnce(new Promise((r) => { pick = r; }));
    await act(async () => { fireEvent.press(screen.getByTestId("support-chat-attach")); });
    view.unmount();
    await act(async () => { pick(picked("b.png")); });
    open();
    expect(attached()).toEqual(["a.png", "b.png"]);
  });

  it("does not get the images somebody was still picking when they signed out", async () => {
    let pick!: (v: unknown) => void;
    mockPick.mockReturnValueOnce(new Promise((r) => { pick = r; }));
    await act(async () => { fireEvent.press(screen.getByTestId("support-chat-attach")); });
    act(() => { useAuthStore.setState({ status: "signedIn", user: { id: "u2", email: "next@dosya.dev", name: "Next", created_at: 1 } } as never); });
    await act(async () => { pick(picked("private.png")); });
    expect(attached()).toEqual([]);
  });
});

describe("the word under an own message", () => {
  it.each([
    ["Sent", { chat_id: "c1" }, {}],
    ["Sending", { chat_id: "" }, { mine: "sending" }],
    // Left on a connection that is gone: the next list says whether it arrived.
    ["Sending", { chat_id: "" }, {}],
  ])("is %s for %j", (label, over, pending) => {
    render(<SupportChatScreen />);
    act(() => {
      useSupportChat.setState({
        messages: [{ id: "mine", author_type: "user", author_id: "u1", author_name: "Una", kind: "text", persona_id: null, body: "did this arrive?", meta: null, attachments: [], created_at: 1, ...over }],
        pending,
      } as never);
    });
    expect(screen.getByText(label)).toBeTruthy();
  });
});
