import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Keyboard, Platform, StyleSheet } from "react-native";
import SupportChatScreen from "./support-chat";
import { __setClientFactory, useSupportChat } from "@/support-chat/store";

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
