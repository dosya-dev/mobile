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

import type { ClientEvent } from "./client";
import type { ServerFrame } from "./types";

const person = (id: string) => ({ id, email: `${id}@example.com`, name: id, created_at: 1 });
const conversation = (id: string) => ({ id, status: "answered", persona: null, ended_by: null, ended_at: null, rating: null, started_at: 1 });

/**
 * The app as it really starts: the Settings tab loads the chat long after the sign-in, so whoever
 * is signed in is there already and no change ever announces them to the chat.
 */
function startAppAs(id: string) {
  jest.resetModules();
  const { useAuthStore } = require("@/auth/authStore") as typeof import("@/auth/authStore");
  useAuthStore.setState({ status: "signedIn", user: person(id) } as never);
  const { useSupportChat, __setClientFactory } = require("./store") as typeof import("./store");
  const app = {
    rest: require("./api") as jest.Mocked<typeof import("./api")>,
    chat: () => useSupportChat.getState(),
    closes: 0,
    emit: (_e: ClientEvent): void => { throw new Error("not connected"); },
    frame: (f: unknown) => app.emit({ type: "frame", frame: f as ServerFrame }),
    signIn: (who: string) => useAuthStore.setState({ status: "signedIn", user: person(who) } as never),
    signOut: () => useAuthStore.setState({ status: "signedOut", user: null } as never),
  };
  __setClientFactory((onEvent) => {
    app.emit = onEvent;
    return { connect() {}, close() { app.closes++; }, send() {}, sendMessage: (_b: string, _i?: string[], mid = "") => mid, discard() {} };
  });
  return app;
}

describe("the chat of a person who was signed in before it was loaded", () => {
  it.each(["signs out", "is replaced by another person"])("is gone when that person %s", async (how) => {
    const app = startAppAs("first");
    app.chat().showChat(true);
    app.emit({ type: "state", state: "online" });
    app.frame({
      v: 1, type: "ready", chat_id: "chat1", conversation: conversation("c1"), staff_online: true, persona_online: false, unread: 0,
      messages: [{ id: "m1", chat_id: "c1", author_type: "user", author_id: "first", author_name: "first", kind: "text", persona_id: null, body: "my private question", meta: null, attachments: [], created_at: 5, persona: null }],
    });
    await app.chat().send("on its way", []);
    expect(app.chat().messages.map((m) => m.body)).toEqual(["my private question", "on its way"]);
    if (how === "signs out") app.signOut();
    else app.signIn("second");
    expect(app.chat()).toMatchObject({ messages: [], conversation: null, lastFailedDraft: null, pending: {}, chatOpen: false });
    expect(app.closes).toBe(1);
  });
});

/** A request the test answers itself, after the person has left. */
function held<T>() {
  let answer!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((r, x) => { answer = r; fail = x; });
  return { promise, answer, fail };
}

describe("an answer to a question the last person asked", () => {
  const untouched = { conversation: null, persona: null, unread: 0, notAvailable: false, lastError: null, history: [], historyFailed: false, historyMessages: [], lastFailedDraft: null, messages: [] };

  it("the state of their chat stays out of the next one", async () => {
    const app = startAppAs("first");
    const summary = held<never>();
    app.rest.fetchChatSummary.mockReturnValue(summary.promise);
    const done = app.chat().refreshSummary();
    app.signIn("second");
    summary.answer({ available: false, chat: null, conversation: conversation("c1"), persona_online: false, staff_online: true, unread: 3 } as never);
    await done;
    expect(app.chat()).toMatchObject(untouched);
  });

  it.each(["comes", "fails"])("their list of conversations stays out when it %s", async (how) => {
    const app = startAppAs("first");
    const list = held<never>();
    app.rest.fetchConversations.mockReturnValue(list.promise);
    const done = app.chat().loadHistory();
    app.signOut();
    if (how === "comes") list.answer([{ id: "c0" }] as never);
    else list.fail(new Error("offline"));
    await done;
    expect(app.chat()).toMatchObject(untouched);
  });

  it("their refused rating and their plan are not said to the next one", async () => {
    const app = startAppAs("first");
    const { ApiError } = require("@/api") as typeof import("@/api");
    const rating = held<never>();
    const upload = held<never>();
    const summary = held<never>();
    app.rest.postRating.mockReturnValue(rating.promise);
    app.rest.uploadChatImages.mockReturnValue(upload.promise);
    app.rest.fetchChatSummary.mockReturnValue(summary.promise);
    app.chat().showChat(true);
    app.frame({ v: 1, type: "ready", chat_id: "chat1", conversation: conversation("c1"), messages: [], staff_online: true, persona_online: false, unread: 0 });
    await app.chat().viewConversation("c0");
    const done = [app.chat().rate(5, true, ""), app.chat().send("look", [{ uri: "file:///a.png", name: "a.png", type: "image/png" }]), app.chat().refreshSummary()];
    app.signOut();
    rating.fail(new ApiError("rating_closed", 409));
    upload.fail(new ApiError("Not found", 404));
    summary.fail(new ApiError("Not found", 404));
    await Promise.all(done);
    expect(app.chat()).toMatchObject(untouched);
  });
});
