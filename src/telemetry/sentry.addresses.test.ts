/**
 * What really leaves the phone: the app's own options run through the real
 * SDK, with a stand-in for its native half that keeps what it is given. That
 * is the envelopes JavaScript sends, the breadcrumbs copied to the native side
 * (which reports a native crash on its own) and the options native starts with.
 */
type Json = Record<string, unknown>;

const mockNative = {
  options: {} as Json,
  envelopes: [] as string[],
  /** Copied over from JavaScript, for the report of a native crash. */
  copied: [] as Json[],
  /** Recorded by the native side itself, merged into every JavaScript error. */
  own: [] as Json[],
};

jest.mock("@sentry/react-native", () => {
  const known: Json = {
    initNativeSdk: async (options: Json) => {
      mockNative.options = options;
      return true;
    },
    captureEnvelope: async (base64: string) => {
      mockNative.envelopes.push(Buffer.from(base64, "base64").toString("utf8"));
      return true;
    },
    addBreadcrumb: (crumb: Json) => {
      mockNative.copied.push(crumb);
    },
    fetchNativeDeviceContexts: async () => ({ contexts: {}, breadcrumbs: mockNative.own }),
  };
  jest.requireActual("react-native").NativeModules.RNSentry = new Proxy(known, {
    get: (target, name: string) => target[name] ?? (() => null),
  });
  return jest.requireActual("@sentry/react-native");
});

import * as Sentry from "@sentry/react-native";
import { buildSentryOptions } from "./sentry";

const API = "https://api.dosya.dev";
const SEARCH = `${API}/api/search?q=passport%20scan&workspace_id=ws1#top=secret`;
const LEAK = /passport|workspace_id|secret/;

/** Enough of an XMLHttpRequest for the SDK to watch one; nothing is sent. */
class FakeXhr {
  readyState = 0;
  status = 0;
  private listeners: (() => void)[] = [];
  open(_method: string, _url: string) {}
  setRequestHeader() {}
  getResponseHeader() {
    return null;
  }
  addEventListener(_type: string, listener: () => void) {
    this.listeners.push(listener);
  }
  send() {
    this.readyState = 4;
    this.status = 200;
    for (const listener of this.listeners) listener();
  }
}

function request(url: string) {
  const xhr = new FakeXhr();
  xhr.open("GET", url);
  xhr.send();
}

/** The reports of one kind that were handed to the native side. */
async function sent(type: "event" | "transaction"): Promise<Json[]> {
  await Sentry.flush();
  return mockNative.envelopes.flatMap((envelope) => {
    const lines = envelope.split("\n").filter(Boolean).slice(1);
    return lines.flatMap((line, i) =>
      i % 2 === 0 && (JSON.parse(line) as Json)["type"] === type ? [JSON.parse(lines[i + 1]!) as Json] : [],
    );
  });
}

beforeAll(() => {
  (globalThis as unknown as Json)["XMLHttpRequest"] = FakeXhr;
  jest.spyOn(console, "warn").mockImplementation(() => {});
  Sentry.init({
    ...buildSentryOptions({ EXPO_PUBLIC_SENTRY_DSN: "https://key@localhost/1" }, false),
    tracesSampleRate: 1,
    // Its loop would keep the test process alive.
    enableStallTracking: false,
  });
});

beforeEach(() => {
  mockNative.envelopes = [];
  mockNative.copied = [];
  mockNative.own = [];
  Sentry.getIsolationScope().clearBreadcrumbs();
});

describe("addresses in what leaves the phone", () => {
  it("an error keeps the paths and loses every query and fragment", async () => {
    mockNative.own = [
      {
        type: "http",
        category: "http",
        timestamp: "2026-01-01T00:00:00.000Z",
        data: { url: `${API}/api/search`, method: "GET", "http.query": "q=passport", "http.fragment": "secret" },
      },
    ];
    request(SEARCH);
    console.warn("[files] could not load", `${API}/api/files/f1/thumb?sig=secret`, new Error(`GET ${SEARCH} failed`));
    Sentry.captureException(new Error(`GET ${SEARCH} failed`), { extra: { source: SEARCH } });

    const [report] = await sent("event");
    expect(JSON.stringify(report)).not.toMatch(LEAK);
    expect(report!["exception"]).toMatchObject({ values: [{ value: `GET ${API}/api/search failed` }] });
    expect(report!["extra"]).toMatchObject({ source: `${API}/api/search` });
    const crumbs = report!["breadcrumbs"] as { category: string; message?: string; data?: Json }[];
    expect(crumbs.map((crumb) => crumb.category)).toEqual(["http", "xhr", "console"]);
    expect(crumbs[0]!.data).toEqual({ url: `${API}/api/search`, method: "GET" });
    expect(crumbs[1]!.data).toMatchObject({ url: `${API}/api/search`, status_code: 200 });
    expect(crumbs[2]!.message).toContain(`could not load ${API}/api/files/f1/thumb Error: GET ${API}/api/search failed`);
  });

  it("a performance trace keeps the paths and loses every query and fragment", async () => {
    Sentry.startSpan({ name: "search", op: "navigation", forceTransaction: true }, () => request(SEARCH));

    const [report] = await sent("transaction");
    expect(JSON.stringify(report)).not.toMatch(LEAK);
    expect(report!["spans"]).toMatchObject([{ op: "http.client", description: `GET ${API}/api/search` }]);
  });

  it("the breadcrumbs copied to the native side are clean as well, what was logged included", () => {
    request(SEARCH);
    console.warn("[files] could not load", { source: { uri: SEARCH } }, new Error(`GET ${SEARCH} failed`));

    expect(JSON.stringify(mockNative.copied)).not.toMatch(LEAK);
    expect(mockNative.copied).toMatchObject([
      { category: "xhr", data: { url: `${API}/api/search`, status_code: 200 } },
      {
        category: "console",
        data: {
          arguments: [
            "[files] could not load",
            { source: { uri: `${API}/api/search` } },
            { name: "Error", message: `GET ${API}/api/search failed` },
          ],
        },
      },
    ]);
  });

  it("the native side does not record requests itself, it would keep their query for a crash report", () => {
    expect(mockNative.options["enableNetworkBreadcrumbs"]).toBe(false);
  });

  it("the Vault's unlock ceremony is in no trace", async () => {
    Sentry.startSpan({ name: "vault", op: "navigation", forceTransaction: true }, () => {
      request(`${API}/api/e2ee/oprf-evaluate`);
      request(`${API}/api/files`);
      request(`${API}/api/e2ee/user-keys?x=1`);
    });

    const [report] = await sent("transaction");
    expect(report!["spans"]).toMatchObject([{ description: `GET ${API}/api/files` }]);
  });
});
