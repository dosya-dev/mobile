jest.mock("./api", () => ({
  fetchChatSummary: jest.fn(),
  fetchChatMessages: jest.fn(async () => []),
  postChatMessage: jest.fn(),
  postChatSeen: jest.fn(async () => undefined),
  uploadChatImages: jest.fn(),
  chatSocketUrl: () => "wss://x/socket",
  fetchConversations: jest.fn(async () => []),
  fetchConversationMessages: jest.fn(async () => []),
  endConversation: jest.fn(),
  startConversation: jest.fn(),
  postRating: jest.fn(),
  AuthedChatSocket: function AuthedChatSocket() {},
}));

import { AppState } from "react-native";
import * as rest from "./api";
import { ApiError } from "@/api";
import { useAuthStore } from "@/auth/authStore";
import { restErrorCode, type ClientEvent, type ConnState } from "./client";
import { __setClientFactory, useSupportChat } from "./store";
import type { ClientFrame, Conversation, LiveMessage, ServerFrame } from "./types";

class FakeClient {
  connects = 0; closes = 0; sent: ClientFrame[] = []; discarded: string[] = [];
  messages: { id: string; body: string; ids?: string[] }[] = [];
  constructor(public onEvent: (e: ClientEvent) => void) {}
  connect() { this.connects++; }
  close() { this.closes++; }
  send(f: ClientFrame) { this.sent.push(f); }
  sendMessage(body: string, ids?: string[], id = "msg_fixed") { this.messages.push({ id, body, ids }); return id; }
  discard(id: string) { this.discarded.push(id); }
  frame(frame: ServerFrame, status?: number) { this.onEvent(status === undefined ? { type: "frame", frame } : { type: "frame", frame, status }); }
  state(state: ConnState) { this.onEvent({ type: "state", state }); }
}

let fake: FakeClient | null;
let created = 0;
const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({ id, status: "answered", persona: null, ended_by: null, ended_at: null, rating: null, started_at: 1, ...over });
const staffMsg = (id: string, body = "hello"): LiveMessage => ({
  id, chat_id: "c1", author_type: "staff", author_id: "s", author_name: "Carl", kind: "text",
  persona_id: null, body, meta: null, attachments: [], created_at: 10, persona: null,
});

const ready = (over: Partial<Extract<ServerFrame, { type: "ready" }>> = {}): ServerFrame => ({
  v: 1, type: "ready", chat_id: "chat1", conversation: conv("c1"), messages: [], staff_online: true, persona_online: false, unread: 0, ...over,
} as ServerFrame);
const png = (name: string) => ({ uri: `file:///${name}`, name, type: "image/png" });
const uploaded = [{ id: "att1", file_name: "a.png", content_type: "image/png", size_bytes: 1 }];
/** An upload the test ends itself. */
function holdUpload() {
  let finish!: () => void;
  let fail!: (e: unknown) => void;
  (rest.uploadChatImages as jest.Mock).mockReturnValue(new Promise((r, x) => { finish = () => r(uploaded); fail = x; }));
  return { finish: () => finish(), fail: (e: unknown) => fail(e) };
}

beforeEach(() => {
  created = 0;
  fake = null;
  jest.clearAllMocks();
  Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
  __setClientFactory((onEvent) => { created++; fake = new FakeClient(onEvent); return fake as never; });
  useSupportChat.getState().__reset();
});
afterEach(() => __setClientFactory(null));

describe("mobile support chat store", () => {
  it("opens the socket only while the chat screen shows", () => {
    expect(created).toBe(0);
    useSupportChat.getState().showChat(true);
    expect(created).toBe(1);
    useSupportChat.getState().showChat(false);
    expect(fake!.closes).toBe(1);
    expect(useSupportChat.getState().conn).toBe("idle");
  });

  it("the summary fills the unread count for the Settings row without connecting", async () => {
    (rest.fetchChatSummary as jest.Mock).mockResolvedValue({
      available: true, chat: null, conversation: conv("c1"), persona_online: false, staff_online: false, unread: 2,
    });
    await useSupportChat.getState().refreshSummary();
    expect(useSupportChat.getState().unread).toBe(2);
    expect(created).toBe(0);
  });

  it("a reply on screen in the foreground is seen at once; in the background it counts unread", () => {
    useSupportChat.getState().showChat(true);
    fake!.frame({ v: 1, type: "message", message: staffMsg("m1") });
    expect(useSupportChat.getState().unread).toBe(0);
    expect(fake!.sent).toContainEqual({ v: 1, type: "seen", last_message_id: "m1" });
    Object.defineProperty(AppState, "currentState", { value: "background", configurable: true });
    fake!.frame({ v: 1, type: "message", message: staffMsg("m2") });
    expect(useSupportChat.getState().unread).toBe(1);
  });

  it("image sends show at once from the picked uri, then go out with the uploaded ids", async () => {
    let finish!: (a: unknown) => void;
    (rest.uploadChatImages as jest.Mock).mockReturnValue(new Promise((r) => { finish = r; }));
    useSupportChat.getState().showChat(true);
    const done = useSupportChat.getState().send("pic", [{ uri: "file:///a.png", name: "a.png", type: "image/png" }]);
    const row = useSupportChat.getState().messages.at(-1)!;
    expect(row.previews).toEqual([{ key: expect.any(String), url: "file:///a.png", name: "a.png" }]);
    expect(useSupportChat.getState().pending[row.id]).toBe("uploading");
    finish([{ id: "att1", file_name: "a.png", content_type: "image/png", size_bytes: 1 }]);
    await done;
    expect(fake!.messages[0]).toMatchObject({ id: row.id, body: "pic", ids: ["att1"] });
  });

  it.each([
    ["an image over the limit", new ApiError("Each image must be under 5 MB", 413), "too_large"],
    ["a file that is no image", new ApiError("Only PNG, JPEG, WebP, and GIF images are allowed", 400), "not_image"],
    ["no connection", new ApiError("Network request failed", 0), "offline"],
    ["anything else", new ApiError("boom", 500), "other"],
  ])("a failed upload removes the row and gives back the text, the images and the reason: %s", async (_name, error, why) => {
    (rest.uploadChatImages as jest.Mock).mockRejectedValue(error);
    const files = [png("a.png"), png("b.png")];
    useSupportChat.getState().showChat(true);
    await useSupportChat.getState().send("pic", files);
    expect(useSupportChat.getState()).toMatchObject({ messages: [], pending: {} });
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "pic", files, why });
    expect(fake!.messages).toHaveLength(0);
  });

  it("a plan without live chat gives the message back without a reason of its own: the plan line says it", async () => {
    (rest.uploadChatImages as jest.Mock).mockRejectedValue(new ApiError("Not found", 404));
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    await useSupportChat.getState().send("pic", files);
    expect(useSupportChat.getState()).toMatchObject({ notAvailable: true, lastFailedDraft: { body: "pic", files, why: null } });
  });

  it.each(["finishes", "fails"])("leaving the screen during an upload keeps the message for the next visit, however the upload ends: %s", async (end) => {
    const upload = holdUpload();
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    const done = useSupportChat.getState().send("pic", files);
    useSupportChat.getState().showChat(false);
    if (end === "finishes") upload.finish();
    else upload.fail(new ApiError("Network request failed", 0));
    await done;
    expect(fake!.messages).toHaveLength(0);
    expect(useSupportChat.getState()).toMatchObject({ messages: [], lastFailedDraft: { body: "pic", files, why: "other" } });
  });

  it("leaving the screen gives back a message that waits for the connection, not one that has left", async () => {
    useSupportChat.getState().showChat(true);
    fake!.state("online");
    await useSupportChat.getState().send("has left", []);
    useSupportChat.getState().showChat(false);
    expect(useSupportChat.getState().lastFailedDraft).toBeNull();
    useSupportChat.getState().showChat(true);
    fake!.state("reconnecting");
    await useSupportChat.getState().send("still waiting", []);
    useSupportChat.getState().showChat(false);
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "still waiting", files: [], why: "other" });
    expect(useSupportChat.getState().messages.map((m) => m.body)).toEqual(["has left"]);
  });

  it("a message sent just before leaving is kept when the room has it and given back when it never arrived", async () => {
    (rest.uploadChatImages as jest.Mock).mockResolvedValue(uploaded);
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    fake!.state("online");
    fake!.frame(ready());
    await useSupportChat.getState().send("arrived", []);
    await useSupportChat.getState().send("lost on the way", files);
    const [arrived] = fake!.messages.map((m) => m.id);
    useSupportChat.getState().showChat(false);
    useSupportChat.getState().showChat(true);
    fake!.state("online");
    // Sent on the new connection before the room has listed anything: still on its way, not lost.
    await useSupportChat.getState().send("new", []);
    fake!.frame(ready({ messages: [{ ...staffMsg(arrived), author_type: "user", body: "arrived" }] }));
    expect(useSupportChat.getState().messages.map((m) => m.body)).toEqual(["arrived", "new"]);
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "lost on the way", files, why: "other" });
  });

  it("signing out during an upload leaves nothing behind for the next person", async () => {
    const upload = holdUpload();
    useAuthStore.setState({ user: { id: "u1", email: "a@b.c", name: "A", created_at: 1 } } as never);
    useSupportChat.getState().showChat(true);
    const done = useSupportChat.getState().send("private", [png("a.png")]);
    useAuthStore.setState({ user: { id: "u2", email: "b@b.c", name: "B", created_at: 1 } } as never);
    useSupportChat.getState().showChat(false); // the screen goes away after the store was emptied
    upload.fail(new ApiError("Unauthorized", 401));
    await done;
    expect(useSupportChat.getState().lastFailedDraft).toBeNull();
    useAuthStore.setState({ user: null } as never);
  });

  it("another conversation becoming the active one during an upload gives the message back", async () => {
    const upload = holdUpload();
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    fake!.frame(ready());
    const done = useSupportChat.getState().send("pic", files);
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c2") });
    upload.finish();
    await done;
    expect(fake!.messages).toHaveLength(0);
    expect(useSupportChat.getState()).toMatchObject({ messages: [], pending: {}, lastFailedDraft: { body: "pic", files, why: "other" } });
  });

  it("a message that has left when another conversation becomes active stays until the room answers", async () => {
    (rest.uploadChatImages as jest.Mock).mockResolvedValue(uploaded);
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    fake!.frame(ready());
    await useSupportChat.getState().send("kept", []);
    await useSupportChat.getState().send("refused", files);
    const [kept, refused] = fake!.messages.map((m) => m.id);
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c2") });
    expect(useSupportChat.getState().messages.map((m) => m.id)).toEqual([kept, refused]);
    fake!.frame({ v: 1, type: "error", code: "bad_frame", message: "an image of this message is not available" });
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "refused", files, why: "other" });
    fake!.frame({ v: 1, type: "ack", id: kept, message: { ...staffMsg(kept), author_type: "user" } });
    expect(useSupportChat.getState().messages.map((m) => m.id)).toEqual([kept]);
    expect(useSupportChat.getState().pending[kept]).toBe("sent");
  });

  it("a message refused after its upload comes back with its images; an accepted one keeps none", async () => {
    (rest.uploadChatImages as jest.Mock).mockResolvedValue(uploaded);
    const files = [png("a.png")];
    useSupportChat.getState().showChat(true);
    await useSupportChat.getState().send("accepted", files);
    const id = fake!.messages[0].id;
    fake!.frame({ v: 1, type: "ack", id, message: { ...staffMsg(id), author_type: "user" } });
    expect(useSupportChat.getState().messages.find((m) => m.id === id)?.files).toBeUndefined();
    await useSupportChat.getState().send("refused", files);
    fake!.frame({ v: 1, type: "error", code: "rate_limited", message: "slow" });
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "refused", files, why: "other" });
  });

  it("a message that fails while the live connection is down says so", async () => {
    useSupportChat.getState().showChat(true);
    fake!.state("polling");
    await useSupportChat.getState().send("x", []);
    fake!.frame({ v: 1, type: "error", code: "bad_frame", message: "send_failed" }, 0);
    expect(useSupportChat.getState().lastFailedDraft).toMatchObject({ body: "x", files: [], why: "offline" });
  });

  it("an unanswered message comes back after the wait and blames the connection", async () => {
    jest.useFakeTimers();
    try {
      useSupportChat.getState().showChat(true);
      await useSupportChat.getState().send("hello?", []);
      jest.advanceTimersByTime(15_000);
      expect(useSupportChat.getState()).toMatchObject({ messages: [], lastFailedDraft: { body: "hello?", files: [], why: "offline" } });
    } finally {
      jest.useRealTimers();
    }
  });

  it("messages that fail while no box is there to take them all come back, in order, and once", async () => {
    (rest.uploadChatImages as jest.Mock).mockRejectedValue(new ApiError("big", 413));
    const [a, b] = [png("a.png"), png("b.png")];
    useSupportChat.getState().showChat(true);
    await useSupportChat.getState().send("one", [a]);
    await useSupportChat.getState().send("two", [b]);
    expect(useSupportChat.getState().takeFailedDraft()).toMatchObject({ body: "one\ntwo", files: [a, b], why: "too_large" });
    expect(useSupportChat.getState().takeFailedDraft()).toBeNull();
  });

  it("every message on its way to a conversation that has ended comes back once the ended screen is there", async () => {
    (rest.fetchChatSummary as jest.Mock).mockResolvedValue({
      available: true, chat: null, conversation: conv("c1", { status: "ended", ended_at: 5 }), persona_online: false, staff_online: true, unread: 0,
    });
    useSupportChat.getState().showChat(true);
    fake!.frame(ready());
    await useSupportChat.getState().send("first", []);
    await useSupportChat.getState().send("second", []);
    fake!.frame({ v: 1, type: "error", code: "conversation_ended", message: "ended" });
    fake!.frame({ v: 1, type: "error", code: "conversation_ended", message: "ended" });
    await new Promise((r) => setTimeout(r, 0));
    expect(useSupportChat.getState()).toMatchObject({ justEnded: true, messages: [], lastFailedDraft: { body: "first\nsecond", files: [], why: "other" } });
  });

  it("signing out drops the socket and the thread", () => {
    useAuthStore.setState({ user: { id: "u1", email: "a@b.c", name: "A", created_at: 1 } } as never);
    useSupportChat.getState().showChat(true);
    fake!.frame({ v: 1, type: "message", message: staffMsg("m1") });
    useAuthStore.setState({ user: null } as never);
    expect(useSupportChat.getState().messages).toHaveLength(0);
    expect(useSupportChat.getState().chatOpen).toBe(false);
  });

  it("an end on screen is \"just ended\"; Start then only clears the screen and the next conversation resets the thread", () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ messages: [staffMsg("m1")] }));
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c1", { status: "ended", ended_by: "user", ended_at: 5 }) });
    expect(useSupportChat.getState().messages.map((m) => m.id)).toEqual(["m1"]);
    expect(useSupportChat.getState().justEnded).toBe(true);
    const before = fake!.sent.length;
    useSupportChat.getState().startConversation();
    expect(fake!.sent).toHaveLength(before); // no start frame: the conversation opens with the first message
    expect(useSupportChat.getState().justEnded).toBe(false);
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c2") });
    expect(useSupportChat.getState().conversation?.id).toBe("c2");
    expect(useSupportChat.getState().messages).toEqual([]);
  });

  it("startConversation on an open conversation still sends start", () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready());
    useSupportChat.getState().startConversation();
    expect(fake!.sent.at(-1)).toEqual({ v: 1, type: "start" });
  });

  it("an ended conversation from ready is not \"just ended\"; one that ends on screen is, until the screen goes", () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ conversation: conv("c1", { status: "ended", ended_at: 5 }) }));
    expect(useSupportChat.getState().justEnded).toBe(false);
    fake!.frame(ready({ conversation: conv("c2") }));
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c2", { status: "ended", ended_at: 6 }) });
    expect(useSupportChat.getState().justEnded).toBe(true);
    useSupportChat.getState().skipRating();
    expect(useSupportChat.getState().ratingSkipped).toBe(true);
    useSupportChat.getState().showChat(false);
    expect(useSupportChat.getState()).toMatchObject({ justEnded: false, ratingSkipped: false, queued: null });
  });

  it("a conversation that ends off screen is not \"just ended\"", async () => {
    (rest.fetchChatSummary as jest.Mock)
      .mockResolvedValueOnce({ available: true, chat: null, conversation: conv("c1"), persona_online: false, staff_online: false, unread: 0 })
      .mockResolvedValueOnce({ available: true, chat: null, conversation: conv("c1", { status: "ended", ended_at: 6 }), persona_online: false, staff_online: false, unread: 0 });
    await useSupportChat.getState().refreshSummary();
    await useSupportChat.getState().refreshSummary();
    expect(useSupportChat.getState().conversation?.status).toBe("ended");
    expect(useSupportChat.getState().justEnded).toBe(false);
  });

  it("sending after an end starts a conversation first, then sends the message on it", async () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ conversation: conv("c1", { status: "ended", ended_at: 5 }) }));
    await useSupportChat.getState().send("new question", []);
    expect(fake!.sent.at(-1)).toEqual({ v: 1, type: "start" });
    expect(fake!.messages).toEqual([]);
    await useSupportChat.getState().send("twice", []);
    expect(fake!.sent.filter((f) => f.type === "start")).toHaveLength(1);
    // Only one message can wait for the conversation; the next one goes back to the box.
    expect(useSupportChat.getState().takeFailedDraft()).toMatchObject({ body: "twice", files: [], why: "other" });
    fake!.frame({ v: 1, type: "conversation", conversation: conv("c2", { status: "waiting" }) });
    expect(useSupportChat.getState().queued).toBeNull();
    expect(fake!.messages.map((m) => m.body)).toEqual(["new question"]);
  });

  it("a refused start hands the queued message back to the composer", async () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ conversation: conv("c1", { status: "ended", ended_at: 5 }) }));
    const files = [png("a.png")];
    await useSupportChat.getState().send("new question", files);
    fake!.frame({ v: 1, type: "error", code: "too_many_conversations", message: "x" });
    // No reason of its own: the screen shows the daily limit.
    expect(useSupportChat.getState()).toMatchObject({ queued: null, lastFailedDraft: { body: "new question", files, why: null }, lastError: "too_many_conversations" });
    expect(fake!.messages).toEqual([]);
  });

  it("a new conversation that could not be opened gives back the first message that waits for it", async () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ conversation: conv("c1", { status: "ended", ended_at: 5 }) }));
    fake!.state("polling");
    const files = [png("a.png")];
    await useSupportChat.getState().send("new question", files);
    fake!.frame({ v: 1, type: "error", code: "bad_frame", message: "bad_frame" }, 0);
    expect(useSupportChat.getState()).toMatchObject({ queued: null, lastFailedDraft: { body: "new question", files, why: "offline" } });
  });

  it("leaving the screen gives back the first message that still waits for its conversation", async () => {
    useSupportChat.getState().showChat(true);
    fake!.frame(ready({ conversation: conv("c1", { status: "ended", ended_at: 5 }) }));
    const files = [png("a.png")];
    await useSupportChat.getState().send("new question", files);
    useSupportChat.getState().showChat(false);
    expect(useSupportChat.getState()).toMatchObject({ queued: null, lastFailedDraft: { body: "new question", files, why: "other" } });
  });

  it("restErrorCode reads the chat code from the mobile ApiError", () => {
    expect(restErrorCode(new ApiError("conversation_empty", 409))).toBe("conversation_empty");
    expect(restErrorCode(new ApiError("Something else", 409))).toBeNull();
  });
});

describe("loadHistory", () => {
  it("flags a failed read so the list can say so, and clears it on the next success", async () => {
    (rest.fetchConversations as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    await useSupportChat.getState().loadHistory();
    expect(useSupportChat.getState().historyFailed).toBe(true);
    (rest.fetchConversations as jest.Mock).mockResolvedValueOnce([]);
    await useSupportChat.getState().loadHistory();
    expect(useSupportChat.getState().historyFailed).toBe(false);
  });
});
