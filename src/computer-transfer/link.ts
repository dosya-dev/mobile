import type { ComputerTarget } from "../../modules/dosya-computer-transfer";

/** The start of every code of ours. apps/desktop/src/main/phone-receive/link.ts writes them. */
export const LINK_PREFIX = "dosya://send-to-computer?";

/** The dosya app on a computer. */
export interface AppLink extends ComputerTarget { name: string }
/** A page in a computer's browser (src/pages/phone-to-computer.astro). It cannot be called: the two meet in a room. */
export interface PageLink { room: string; key: string; name: string }
export type ComputerLink = AppLink | PageLink;
export const isPage = (link: ComputerLink): link is PageLink => "room" in link;

/** The addresses of a home or office network, the only ones the desktop app puts in a code. */
function isPrivate(host: string): boolean {
  if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host)) return false;
  const [a, b, c, d] = host.split(".").map(Number);
  if (Math.max(a, b, c, d) > 255) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}
const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;
const ROOM = /^[A-Z0-9]{10}$/;
/** 32 bytes: a certificate's hash or a key. */
const FINGERPRINT = /^[A-Za-z0-9_-]{43}$/;

/** Reads the values of a code, or null when it is not a complete one. */
export function readComputerLink(q: Record<string, string | string[] | undefined>): ComputerLink | null {
  const get = (k: string) => { const v = q[k]; return typeof v === "string" ? v : ""; };
  const name = get("n").slice(0, 80) || "Computer";
  if (get("v") === "2") return ROOM.test(get("r")) && FINGERPRINT.test(get("k")) ? { room: get("r"), key: get("k"), name } : null;
  const hosts = get("h").split(",").filter(isPrivate).slice(0, 6);
  const port = Number(get("p"));
  if (get("v") !== "1" || !hosts.length || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!TOKEN.test(get("t")) || !FINGERPRINT.test(get("f"))) return null;
  return { hosts, port, token: get("t"), fingerprint: get("f"), name };
}

export function parseComputerLink(text: string): ComputerLink | null {
  if (!text.startsWith(LINK_PREFIX)) return null;
  const q: Record<string, string> = {};
  for (const pair of text.slice(LINK_PREFIX.length).split("&")) {
    const at = pair.indexOf("=");
    if (at < 1) continue;
    try { q[pair.slice(0, at)] = decodeURIComponent(pair.slice(at + 1)); } catch { return null; }
  }
  return readComputerLink(q);
}
