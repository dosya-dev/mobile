import * as FileSystem from "expo-file-system/legacy";

/**
 * Decides whether a URI handed to the app by another app may be copied at all.
 *
 * toUploadDrafts() copies with dosya.dev's own permissions, so without this an
 * outside app could hand us a path into our own sandbox - e.g. ACTION_VIEW with
 * file:///data/user/0/dev.dosya/files/offline/<account>/offline.db - and we
 * would read our private data on its behalf (a confused deputy). The Android
 * native receiver (modules/dosya-share-intent) already drops file:// and our
 * own providers; this is the second, independent line so a native regression
 * cannot reintroduce the hole.
 *
 *  - Android: only content:// is legitimate (every modern sender uses a
 *    FileProvider), and never one of our own authorities - we can read our own
 *    providers whether or not they are exported. file:// is refused outright:
 *    path checks cannot see /data/data <-> /data/user/0 symlink aliases.
 *  - iOS: the OS copies every opened document into our Inbox first
 *    (LSSupportsOpeningDocumentsInPlace is false), so the only file:// we
 *    expect is an Inbox one. Anything else inside our container is refused.
 */
export function isAllowedShareSource(uri: string, platform: string): boolean {
  const scheme = uri.slice(0, Math.max(uri.indexOf(":"), 0)).toLowerCase();
  if (scheme === "content") return !isOwnAuthority(authorityOf(uri));
  if (scheme !== "file") return false;
  if (platform !== "ios") return false;

  const path = normalizeFilePath(uri);
  const docs = FileSystem.documentDirectory ? normalizeFilePath(FileSystem.documentDirectory) : null;
  // Fail closed: without knowing where our sandbox is, nothing can be vetted.
  if (path == null || docs == null) return false;

  const container = parentOf(docs);
  const ownRoots = [docs, container];
  if (FileSystem.cacheDirectory) {
    const cache = normalizeFilePath(FileSystem.cacheDirectory);
    if (cache == null) return false;
    ownRoots.push(cache);
  }
  if (!ownRoots.some((root) => isWithin(path, root))) return true;

  // Inside our container: only where iOS delivers opened documents.
  // Documents/Inbox/ historically, tmp/<bundle id>-Inbox/ on newer iOS.
  if (isWithin(path, `${docs}Inbox/`)) return true;
  const rel = path.slice(container.length).split("/");
  return rel.length >= 3 && rel[0] === "tmp" && rel[1].endsWith("-Inbox") && rel[1].length > "-Inbox".length;
}

/** Android package / authority namespace of this app (app.config.ts android.package). */
const OWN_AUTHORITY_PREFIX = "dev.dosya";

function isOwnAuthority(authority: string | null): boolean {
  if (!authority) return true; // no authority = nothing we can vet
  const a = authority.toLowerCase();
  return a === OWN_AUTHORITY_PREFIX || a.startsWith(`${OWN_AUTHORITY_PREFIX}.`);
}

function authorityOf(uri: string): string | null {
  const m = /^content:\/\/([^/?#]*)/i.exec(uri);
  if (!m) return null;
  // Drop any userinfo / port so "x@dev.dosya.documents" cannot dodge the check.
  const host = m[1].slice(m[1].lastIndexOf("@") + 1).replace(/:\d*$/, "");
  return host || null;
}

/**
 * The absolute path a file:// URI names, with percent-escapes decoded, "." and
 * ".." resolved and duplicate slashes collapsed, always ending in "/" for a
 * directory-style input. The iOS "/private" alias of "/var" is stripped so the
 * Inbox URL and documentDirectory compare equal. null when undecodable or
 * when it is not a local file URI.
 */
export function normalizeFilePath(uri: string): string | null {
  const m = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(uri);
  if (!m) return null;
  let raw: string;
  try {
    raw = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  if (raw.includes("\0")) return null;
  const out: string[] = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  if (out[0] === "private" && out[1] === "var") out.shift();
  const trailing = raw.endsWith("/") || raw.endsWith("/.") || raw.endsWith("/..");
  return `/${out.join("/")}${trailing && out.length > 0 ? "/" : ""}`;
}

function parentOf(dir: string): string {
  const trimmed = dir.replace(/\/+$/, "");
  return `${trimmed.slice(0, trimmed.lastIndexOf("/"))}/`;
}

function isWithin(path: string, dir: string): boolean {
  const d = dir.endsWith("/") ? dir : `${dir}/`;
  return path === d.slice(0, -1) || path.startsWith(d);
}
