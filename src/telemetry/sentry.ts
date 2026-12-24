import * as Sentry from "@sentry/react-native";
import { stripBidi } from "@/lib/i18n";
import { scrubAddresses } from "./scrubAddresses.generated";

/**
 * Crash and error reporting (Sentry, org dosya-pty-ltd, project react-native).
 *
 * Before this module the app had NO off-device error signal: the root
 * ErrorBoundary's componentDidCatch was a deliberate no-op, and an unhandled
 * promise rejection outside the React tree vanished. A release crash was
 * invisible until a user wrote in.
 *
 * What is reported: JS exceptions (global handler + unhandled rejections, both
 * wired by the SDK's default ReactNativeErrorHandlers integration), native
 * crashes on both platforms, and whatever the ErrorBoundary catches (see
 * `reportError`). Navigation breadcrumbs come from `navigationIntegration`,
 * registered against expo-router's container in app/_layout.tsx.
 *
 * What is NOT sent: the account's email or name. `setSentryUser` records the
 * opaque user id only, and `scrubEvent` strips anything an integration adds
 * on top (sendDefaultPii is off, so that is belt and braces). Nor the query or
 * the fragment of any address: that is what somebody typed into the search
 * box, a share token, the key of a Vault link, or the name of a small file on
 * its way up. The DSN is a public write-only key, so a checked-in default is
 * fine; EXPO_PUBLIC_SENTRY_DSN overrides it for a different project, and an
 * EMPTY value turns reporting off.
 *
 * Off in dev builds by default - the red box already shows the error, and a
 * dev session's crashes would drown the dashboard. Set EXPO_PUBLIC_SENTRY_DEV=1
 * to exercise the pipeline from a dev build on the USB phone.
 *
 * Source maps: the `@sentry/react-native/expo` plugin (app.config.ts) plus
 * `getSentryExpoConfig` (metro.config.js) upload them at EAS build time, which
 * needs SENTRY_AUTH_TOKEN in the build environment (an EAS secret). Without it
 * the build still succeeds; stack traces just arrive unsymbolicated.
 */

export const DEFAULT_SENTRY_DSN =
  "https://726e1e86a0102af8e9f05d68efcd3378@o4512130123825152.ingest.de.sentry.io/4512130127167568";

/** Sample rate for performance traces. Errors are always sent. */
export const TRACES_SAMPLE_RATE = 0.1;

/** The two variables read, from `process.env` or a test's stand-in. */
export type SentryEnv = Record<string, string | undefined>;

/** The DSN to report to; `null` when reporting is switched off. */
export function resolveDsn(env: SentryEnv = process.env): string | null {
  const configured = env["EXPO_PUBLIC_SENTRY_DSN"];
  if (configured === undefined) return DEFAULT_SENTRY_DSN;
  const trimmed = configured.trim();
  return trimmed === "" ? null : trimmed;
}

/** Whether events should leave the device for this build. */
export function isSentryEnabled(env: SentryEnv = process.env, dev: boolean = __DEV__): boolean {
  if (resolveDsn(env) === null) return false;
  if (!dev) return true;
  return env["EXPO_PUBLIC_SENTRY_DEV"] === "1";
}

/**
 * The environment an event is filed under. A release build is "production"
 * unless EXPO_PUBLIC_SENTRY_ENV names another one: a build made on a desk to
 * measure something (`EXPO_PUBLIC_SENTRY_ENV=local ./gradlew assembleRelease`)
 * otherwise counts its sessions and crashes as real users'. One such phone
 * had put 114 sessions into the production figures by 11-28.
 */
export function resolveEnvironment(env: SentryEnv = process.env, dev: boolean = __DEV__): string {
  if (dev) return "development";
  const named = env["EXPO_PUBLIC_SENTRY_ENV"]?.trim();
  return named ? named : "production";
}

/** The slice of a Sentry event the scrubber touches. */
interface Scrubbable {
  user?: { id?: string | number } & Record<string, unknown>;
  message?: string;
  exception?: { values?: { value?: string }[] };
  breadcrumbs?: { message?: string; data?: Record<string, unknown> }[];
  extra?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown> | null | undefined>;
}

/**
 * Takes the query off a request in the trail, in place: a file's name can stand
 * in it. The iOS library hands it over as a field of its own and decoded, where
 * nobody can tell any more which part of it is the name, so all of it goes.
 */
function dropQuery(data: Record<string, unknown> | undefined): void {
  if (!data) return;
  delete data["http.query"];
  if (typeof data["url"] === "string") data["url"] = data["url"].split("?")[0];
}

/** stripBidi over the string values of one record, in place. Deeper values are left alone. */
function stripBidiValues(record: Record<string, unknown> | null | undefined): void {
  if (!record || typeof record !== "object") return;
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === "string") record[k] = stripBidi(v);
  }
}

/**
 * Drops personal fields an integration may have attached (the user id set by
 * `setSentryUser` survives; email, username and IP do not) and the query and
 * fragment of every address. Exported so the rule is testable without a real
 * SDK.
 */
export function scrubEvent<E extends Scrubbable>(event: E): E {
  if (event.user) {
    const { id } = event.user;
    event.user = id === undefined ? undefined : { id };
  }
  // A message built by t() in a right-to-left language carries direction
  // isolates around its names; they are display-only and never leave the app.
  if (typeof event.message === "string") event.message = stripBidi(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (typeof ex.value === "string") ex.value = stripBidi(ex.value);
  }
  for (const crumb of event.breadcrumbs ?? []) {
    if (typeof crumb.message === "string") crumb.message = stripBidi(crumb.message);
    dropQuery(crumb.data);
    // Console breadcrumbs carry the logged values in data.arguments.
    stripBidiValues(crumb.data);
  }
  stripBidiValues(event.extra);
  for (const ctx of Object.values(event.contexts ?? {})) stripBidiValues(ctx);
  return scrubAddresses(event);
}

/** The slice of a breadcrumb the breadcrumb scrubber touches. */
interface BreadcrumbLike {
  category?: string;
  data?: Record<string, unknown>;
}

/**
 * The Vault's identity endpoints, dropped from breadcrumbs (spec 8.1).
 *
 * The SDK's default breadcrumbs integration records every fetch/XHR as method,
 * url and status - no bodies, so no key material can be in one. What it would
 * still say is "this account ran the unlock ceremony at time T, and here is
 * whether it succeeded", attached to whatever crash follows. That is metadata
 * about the user's own secrets, and dosya has no use for it.
 */
const VAULT_BREADCRUMB_PATHS = ["/api/e2ee/oprf-evaluate", "/api/e2ee/user-keys"];

function isVaultRequest(address: unknown): boolean {
  return typeof address === "string" && VAULT_BREADCRUMB_PATHS.some((path) => address.includes(path));
}

/** Exported so the rule is testable without a real SDK. */
export function scrubBreadcrumb<B extends BreadcrumbLike>(breadcrumb: B): B | null {
  const isRequest = breadcrumb.category === "fetch" || breadcrumb.category === "xhr";
  if (isRequest && isVaultRequest(breadcrumb.data?.["url"])) return null;
  // Not left to `scrubEvent`: the SDK copies every breadcrumb to the native
  // side, which reports a native crash without asking us. What was logged is
  // still raw here, and no report shows more than four levels of it.
  return scrubAddresses(breadcrumb, { depth: 4 });
}

/**
 * `scrubEvent` for a performance trace, which the SDK does not show to
 * `beforeSend`. A trace lists the requests as well, so the Vault's go here too.
 */
export function scrubTrace<E extends Scrubbable & { spans?: { description?: string }[] }>(event: E): E {
  if (event.spans) event.spans = event.spans.filter((span) => !isVaultRequest(span.description));
  return scrubEvent(event);
}

/**
 * One instance, shared between init and the container registration.
 *
 * Time-to-initial-display stays off. On Android the SDK's first-draw listener
 * kept every screen that was ever pushed: the fragment and its whole view
 * tree stayed in memory after the screen was closed (sentry-java issue 6357).
 * Measured on a Galaxy A06, 11-28: ten open-and-close cycles of one screen
 * left 740 views and about 25 MB behind with it on, 70 views with it off,
 * and a session of browsing went from 400 MB to 550 MB. The cost of turning
 * it off is the per-screen "time to initial display" figure in Sentry.
 */
export const navigationIntegration = Sentry.reactNavigationIntegration({
  enableTimeToInitialDisplay: false,
});

/**
 * For the SDK's iOS library, which finds its options by name in what we pass;
 * the option types do not know this one.
 *
 * By itself it notes every request of the system's network layer, query and
 * all, also the uploads no JavaScript ever sees. A native crash is sent with
 * that trail and passes neither `scrubEvent` nor `scrubBreadcrumb`. Our own
 * requests are in the trail without it: the JavaScript side notes them and
 * shares them with the native one. The Android library notes no requests.
 */
const NATIVE_OPTIONS = { enableNetworkBreadcrumbs: false };

export function buildSentryOptions(env: SentryEnv = process.env, dev: boolean = __DEV__): Sentry.ReactNativeOptions {
  return {
    ...NATIVE_OPTIONS,
    dsn: resolveDsn(env) ?? "",
    enabled: isSentryEnabled(env, dev),
    environment: resolveEnvironment(env, dev),
    sendDefaultPii: false,
    tracesSampleRate: TRACES_SAMPLE_RATE,
    integrations: [navigationIntegration],
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubTrace,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}

let initialised = false;

/** Idempotent: app/_layout.tsx calls this at module scope. */
export function initSentry(): void {
  if (initialised) return;
  initialised = true;
  Sentry.init(buildSentryOptions());
}

/** Attach (or clear, with null) the signed-in account's opaque id. */
export function setSentryUser(userId: string | null): void {
  Sentry.setUser(userId ? { id: userId } : null);
}

/** Report an error the app caught itself (boundaries, swallowed catches).
 *  Returns the event id, which a bug report carries as "Error reference". */
export function reportError(error: unknown, extra?: Record<string, unknown>): string | null {
  const id = Sentry.captureException(error, extra ? { extra } : undefined);
  return typeof id === "string" && id.length > 0 ? id : null;
}
