import * as Sentry from "@sentry/react-native";
import {
  DEFAULT_SENTRY_DSN,
  buildSentryOptions,
  initSentry,
  isSentryEnabled,
  navigationIntegration,
  reportError,
  resolveDsn,
  resolveEnvironment,
  scrubBreadcrumb,
  scrubEvent,
  scrubTrace,
  setSentryUser,
} from "./sentry";

// Read before any beforeEach clears it: the integration is built once, when the module loads.
const navigationOptions = (Sentry.reactNavigationIntegration as jest.Mock).mock.calls[0]?.[0];

// On Android the SDK's first-draw listener kept every screen ever pushed, view
// tree and all, after it was closed (sentry-java issue 6357): ten visits to
// one screen left 740 views behind on a Galaxy A06. Do not turn it back on
// without measuring that again.
describe("navigation integration", () => {
  it("leaves time-to-initial-display off", () => {
    expect(navigationOptions).toEqual(expect.objectContaining({ enableTimeToInitialDisplay: false }));
  });
});

describe("resolveDsn", () => {
  it("falls back to the checked-in project DSN", () => {
    expect(resolveDsn({})).toBe(DEFAULT_SENTRY_DSN);
  });

  it("prefers an explicit override", () => {
    expect(resolveDsn({ EXPO_PUBLIC_SENTRY_DSN: " https://k@o1.ingest.sentry.io/2 " })).toBe(
      "https://k@o1.ingest.sentry.io/2",
    );
  });

  it("treats an empty override as 'reporting off'", () => {
    expect(resolveDsn({ EXPO_PUBLIC_SENTRY_DSN: "" })).toBeNull();
    expect(resolveDsn({ EXPO_PUBLIC_SENTRY_DSN: "   " })).toBeNull();
  });
});

describe("resolveEnvironment", () => {
  it("files a release build under production", () => {
    expect(resolveEnvironment({}, false)).toBe("production");
    expect(resolveEnvironment({ EXPO_PUBLIC_SENTRY_ENV: "  " }, false)).toBe("production");
  });
  it("lets a build made to measure something name its own, so it stays out of the real figures", () => {
    expect(resolveEnvironment({ EXPO_PUBLIC_SENTRY_ENV: "local" }, false)).toBe("local");
    expect(buildSentryOptions({ EXPO_PUBLIC_SENTRY_ENV: "local" }, false).environment).toBe("local");
  });
  it("keeps a dev build under development whatever is named", () => {
    expect(resolveEnvironment({ EXPO_PUBLIC_SENTRY_ENV: "local" }, true)).toBe("development");
  });
});

describe("isSentryEnabled", () => {
  it("is on for release builds", () => {
    expect(isSentryEnabled({}, false)).toBe(true);
  });

  it("is off for dev builds unless EXPO_PUBLIC_SENTRY_DEV=1", () => {
    expect(isSentryEnabled({}, true)).toBe(false);
    expect(isSentryEnabled({ EXPO_PUBLIC_SENTRY_DEV: "true" }, true)).toBe(false);
    expect(isSentryEnabled({ EXPO_PUBLIC_SENTRY_DEV: "1" }, true)).toBe(true);
  });

  it("is off whenever the DSN is blanked, even in release", () => {
    expect(isSentryEnabled({ EXPO_PUBLIC_SENTRY_DSN: "" }, false)).toBe(false);
  });
});

describe("scrubEvent", () => {
  it("keeps the opaque user id and drops everything else about the user", () => {
    const event = scrubEvent({
      user: { id: "usr_1", email: "a@b.c", username: "a", ip_address: "1.2.3.4" },
    });
    expect(event.user).toEqual({ id: "usr_1" });
  });

  it("clears a user block that has no id", () => {
    expect(scrubEvent({ user: { email: "a@b.c" } }).user).toBeUndefined();
  });

  it("leaves an event without a user alone", () => {
    const event = { message: "hi", user: undefined };
    expect(scrubEvent(event)).toBe(event);
    expect(event.user).toBeUndefined();
  });

  it("keeps the path of an address and drops its query and fragment", () => {
    const event = scrubEvent({
      message: "GET https://api.dosya.dev/api/search?q=passport failed",
      extra: { url: "https://api.dosya.dev/api/search?q=passport#top" },
    });
    expect(event).toEqual({
      message: "GET https://api.dosya.dev/api/search failed",
      extra: { url: "https://api.dosya.dev/api/search" },
    });
  });
});

describe("scrubTrace", () => {
  it("cleans a trace like an error and leaves the Vault's unlock ceremony out", () => {
    const trace = scrubTrace({
      user: { id: "usr_1", email: "a@b.c" },
      spans: [
        { description: "GET https://api.dosya.dev/api/search?q=passport" },
        { description: "POST https://api.dosya.dev/api/e2ee/oprf-evaluate" },
        {},
      ],
    });
    expect(trace).toEqual({
      user: { id: "usr_1" },
      spans: [{ description: "GET https://api.dosya.dev/api/search" }, {}],
    });
    expect(scrubTrace({ message: "no spans" })).toEqual({ message: "no spans" });
  });
});

describe("the trail of requests", () => {
  // A small upload carries the name of the file in its address.
  it("cuts the query off every request in the trail, and leaves the rest of the trail alone", () => {
    const address = "https://api.dosya.dev/api/upload/file";
    const event = scrubEvent({
      breadcrumbs: [
        { category: "http", data: { url: address, method: "PUT", "http.query": "workspace_id=ws_1&file_name=Payslip Jane & Joe=#1.pdf", status_code: 201 } },
        { category: "fetch", data: { url: `${address}?file_name=Payslip%20Jane.pdf&folder_id=fld_1`, method: "PUT" } },
        { category: "fetch", data: { url: "https://api.dosya.dev/api/upload/init", method: "POST" } },
        { category: "navigation", data: { from: "/files", to: "/uploads" } },
        { category: "console", message: "why?" },
      ],
    });
    expect(event.breadcrumbs).toEqual([
      { category: "http", data: { url: address, method: "PUT", status_code: 201 } },
      { category: "fetch", data: { url: address, method: "PUT" } },
      { category: "fetch", data: { url: "https://api.dosya.dev/api/upload/init", method: "POST" } },
      { category: "navigation", data: { from: "/files", to: "/uploads" } },
      { category: "console", message: "why?" },
    ]);
  });
});

describe("buildSentryOptions", () => {
  it("names the environment after the build type and never sends default PII", () => {
    const release = buildSentryOptions({}, false);
    expect(release).toMatchObject({
      dsn: DEFAULT_SENTRY_DSN,
      enabled: true,
      environment: "production",
      sendDefaultPii: false,
      beforeSend: scrubEvent,
      // `beforeSend` is asked about errors only.
      beforeSendTransaction: scrubTrace,
    });
    expect(release.integrations).toContain(navigationIntegration);
    expect(buildSentryOptions({}, true)).toMatchObject({ enabled: false, environment: "development" });
  });

  // It would note every upload with the file's name, and a native crash is sent
  // with that trail before any JavaScript can look at it.
  it("does not let the iOS library note network requests by itself", () => {
    expect(buildSentryOptions({}, false)).toMatchObject({ enableNetworkBreadcrumbs: false });
  });
});

describe("SDK wiring", () => {
  beforeEach(() => jest.clearAllMocks());

  it("initialises the SDK once, however many times the layout module evaluates", () => {
    initSentry();
    initSentry();
    expect(Sentry.init).toHaveBeenCalledTimes(1);
    expect(Sentry.init).toHaveBeenCalledWith(expect.objectContaining({ dsn: DEFAULT_SENTRY_DSN }));
  });

  it("records only the account id, and clears it on sign-out", () => {
    setSentryUser("usr_9");
    expect(Sentry.setUser).toHaveBeenCalledWith({ id: "usr_9" });
    setSentryUser(null);
    expect(Sentry.setUser).toHaveBeenLastCalledWith(null);
  });

  it("forwards caught errors with their context", () => {
    const err = new Error("boom");
    reportError(err, { componentStack: "in Foo" });
    expect(Sentry.captureException).toHaveBeenCalledWith(err, { extra: { componentStack: "in Foo" } });
    reportError(err);
    expect(Sentry.captureException).toHaveBeenLastCalledWith(err, undefined);
  });
});

describe("scrubBreadcrumb", () => {
  it("drops the request breadcrumbs of the Vault's unlock ceremony (spec 8.1)", () => {
    // No key material is in them, but "this account ran the unlock ceremony at
    // time T" is not ours to collect either.
    expect(scrubBreadcrumb({ category: "fetch", data: { url: "https://api.dosya.dev/api/e2ee/oprf-evaluate", method: "POST" } })).toBeNull();
    expect(scrubBreadcrumb({ category: "xhr", data: { url: "https://api.dosya.dev/api/e2ee/user-keys?x=1" } })).toBeNull();
  });

  it("keeps every other breadcrumb, requests included", () => {
    const request = { category: "fetch", data: { url: "https://api.dosya.dev/api/files" } };
    expect(scrubBreadcrumb(request)).toBe(request);
    const navigation = { category: "navigation", data: { url: "/vault" } };
    expect(scrubBreadcrumb(navigation)).toBe(navigation);
    const bare = { category: "fetch" };
    expect(scrubBreadcrumb(bare)).toBe(bare);
  });

  it("keeps the path of an address and drops its query and fragment", () => {
    const request = { category: "xhr", data: { url: "https://api.dosya.dev/api/search?q=passport", status_code: 200 } };
    expect(scrubBreadcrumb(request)).toEqual({
      category: "xhr",
      data: { url: "https://api.dosya.dev/api/search", status_code: 200 },
    });
  });

  it("is the hook the SDK is initialised with", () => {
    expect(buildSentryOptions({}, false).beforeBreadcrumb).toBe(scrubBreadcrumb);
  });
});
