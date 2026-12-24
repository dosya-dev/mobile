import * as SecureStore from "expo-secure-store";
import { ensureDeviceId } from "@/lib/deviceId";
import { computerTransferNative } from "../../modules/dosya-computer-transfer";
import { readComputerLink, type ComputerLink } from "./link";

/** The computer this phone last sent to, so the code is scanned once. */
const KEY = "dosya.computer-transfer.computer";
/** Long enough to answer iOS's "find devices on your local network" question. */
const PAIR_TIMEOUT_MS = 40_000;
const HELLO_TIMEOUT_MS = 6_000;

export async function savedComputer(): Promise<ComputerLink | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as ComputerLink;
    return readComputerLink({ v: "1", h: c.hosts.join(","), p: String(c.port), t: c.token, f: c.fingerprint, n: c.name });
  } catch {
    return null;
  }
}

export async function forgetComputer(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}

/** Exchanges the one-time token of the code for this phone's own. */
export async function pairComputer(link: ComputerLink): Promise<ComputerLink> {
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
  const { name: _name, ...target } = computer;
  await computerTransferNative!.ask(target, "/v1/hello", {}, HELLO_TIMEOUT_MS);
}

export function errorCode(e: unknown): string {
  return typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : "failed";
}
