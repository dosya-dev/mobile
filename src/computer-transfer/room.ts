import { API_BASE_URL } from "@/api/config";

/**
 * Leaves the phone's address where the page of the code looks for it: the same
 * rooms two browsers use for LAN Transfer, open to everybody. The address is
 * sealed with the key of the code, so our server cannot read it. Without the
 * account's token on purpose: nobody needs to know who sends photos where.
 */
const TIMEOUT_MS = 15_000;

const problem = (code: string) => Object.assign(new Error(code), { code });

async function post(path: string, body: object): Promise<Record<string, unknown>> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}/api/lan-transfer/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "omit", signal: stop.signal,
    });
  } catch {
    throw problem("offline");
  } finally {
    clearTimeout(timer);
  }
  // Gone after ten minutes, and taken by the first phone.
  if (res.status === 404 || res.status === 409) throw problem("code_used");
  if (!res.ok) throw problem("failed");
  return (await res.json()) as Record<string, unknown>;
}

export async function leaveAddress(roomCode: string, address: string): Promise<void> {
  const { guestSecret } = await post("join", { roomCode });
  await post("signal", { roomCode, secret: guestSecret, type: "answer", data: { address } });
}
