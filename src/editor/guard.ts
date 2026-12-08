import { DOCUMENT_SERVER_ORIGINS } from "@/api/config";

/*
 * The checks that decide whether the ONLYOFFICE editor page may load api.js at
 * all. Kept apart from ./api so the screen can run them even where a test
 * replaces the API module.
 */

/** One or more space-separated SRI hashes (two during a Document Server upgrade). */
export function isSriValue(value: string): boolean {
  return value.length > 0 && value.split(/\s+/).every((h) => /^sha(256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(h));
}

/**
 * The document server's origin, if the API named one this build trusts.
 *
 * The value becomes the WebView's baseUrl and the source of a script that
 * runs next to the signed config, so it must be an https origin on the
 * allowlist and nothing else: no path, credentials or query, and no character
 * that could mean something to HTML or JavaScript. Parsed by hand because
 * React Native's URL implementation does not provide `origin`.
 */
export function documentServerOrigin(url: string): string | null {
  const m = /^https:\/\/([a-z0-9.-]+(?::\d{1,5})?)\/?$/i.exec((url ?? "").trim());
  if (!m) return null;
  const origin = `https://${m[1].toLowerCase()}`;
  return DOCUMENT_SERVER_ORIGINS.includes(origin) ? origin : null;
}

/** Why the editor page will not load api.js, or null when it can. */
export function editorConfigProblem(input: { documentServerUrl: string; documentServerApiIntegrity?: string }): "server" | "integrity" | null {
  if (!documentServerOrigin(input.documentServerUrl)) return "server";
  if (!isSriValue((input.documentServerApiIntegrity ?? "").trim())) return "integrity";
  return null;
}
