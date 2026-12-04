import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

/**
 * Whether VoiceOver or TalkBack is running, kept current.
 *
 * One module-level subscription shared by every caller: a file list asks
 * this once per row, and a listener per row would be hundreds of native
 * subscriptions for one boolean. The first subscriber starts it, the last
 * one to leave stops it.
 */
let enabled = false;
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;

function set(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stop) {
    let alive = true;
    // Defensive: a test mock (or an old platform shim) may leave either call
    // missing or returning nothing; the answer then stays "off".
    let first: Promise<boolean | undefined>;
    try {
      first = Promise.resolve(AccessibilityInfo.isScreenReaderEnabled?.());
    } catch {
      first = Promise.resolve(false);
    }
    first.then((on) => { if (alive) set(!!on); }).catch(() => {});
    let sub: { remove?: () => void } | undefined;
    try {
      sub = AccessibilityInfo.addEventListener?.("screenReaderChanged", (on: boolean) => set(!!on));
    } catch {
      sub = undefined;
    }
    stop = () => { alive = false; sub?.remove?.(); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stop) {
      stop();
      stop = null;
    }
  };
}

const read = () => enabled;

export function useScreenReaderEnabled(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}

/** Tests only: forget the last known state between cases. */
export function resetScreenReaderForTests(): void {
  enabled = false;
}
