import * as SecureStore from "expo-secure-store";
import { ensureDeviceId } from "@/lib/deviceId";
import { computerTransferNative, type SendResult } from "../../modules/dosya-computer-transfer";
import { isPage, readComputerLink, type AppLink, type ComputerLink, type PageLink } from "./link";
import { leaveAddress } from "./room";

/** The computer this phone last sent to, so the code is scanned once. */
const KEY = "dosya.computer-transfer.computer";
/** Long enough to answer iOS's "find devices on your local network" question. */
const PAIR_TIMEOUT_MS = 40_000;
const HELLO_TIMEOUT_MS = 6_000;
/** Long enough to answer Chrome's question on the computer. */
const PAGE_TIMEOUT_MS = 60_000;

export async function savedComputer(): Promise<ComputerLink | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as AppLink;
    return readComputerLink({ v: "1", h: c.hosts.join(","), p: String(c.port), t: c.token, f: c.fingerprint, n: c.name });
  } catch {
    return null;
  }
}

export async function forgetComputer(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}

/** Not remembered: a page is gone when its tab is. */
async function meetPage(link: PageLink): Promise<PageLink> {
  const native = computerTransferNative!;
  if (!native.openPage || !native.askPage) throw Object.assign(new Error("update_app"), { code: "update_app" });
  await leaveAddress(link.room, await native.openPage(link.key));
  await native.askPage("/v1/hello", { deviceName: native.deviceName() }, PAGE_TIMEOUT_MS)
    .catch(() => { throw Object.assign(new Error("page_unreachable"), { code: "page_unreachable" }); });
  return link;
}

/** Exchanges the one-time token of the code for this phone's own. */
export async function pairComputer(link: ComputerLink): Promise<ComputerLink> {
  if (isPage(link)) return meetPage(link);
  const { name: _name, ...target } = link;
  const answer = await computerTransferNative!.ask(
    target, "/v1/pair", { deviceId: await ensureDeviceId(), deviceName: computerTransferNative!.deviceName() }, PAIR_TIMEOUT_MS,
  );
  const paired = { ...link, token: String(answer.token ?? "") };
  await SecureStore.setItemAsync(KEY, JSON.stringify(paired));
  return paired;
}

/** Whether the computer is there and still knows this phone. Rejects with the reason. */
export async function greetComputer(computer: ComputerLink): Promise<void> {
  if (isPage(computer)) {
    await computerTransferNative!.askPage!("/v1/hello", { deviceName: computerTransferNative!.deviceName() }, HELLO_TIMEOUT_MS)
      .catch(() => { throw Object.assign(new Error("page_gone"), { code: "page_gone" }); });
    return;
  }
  const { name: _name, ...target } = computer;
  await computerTransferNative!.ask(target, "/v1/hello", {}, HELLO_TIMEOUT_MS);
}

export async function sendTo(computer: ComputerLink): Promise<SendResult> {
  if (isPage(computer)) return computerTransferNative!.sendToPage!(true);
  const { name: _name, ...target } = computer;
  return computerTransferNative!.send(target, true);
}

export function errorCode(e: unknown): string {
  return typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : "failed";
}
