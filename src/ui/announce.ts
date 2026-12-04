import { useEffect, useRef } from "react";
import { AccessibilityInfo, Platform, findNodeHandle } from "react-native";

/**
 * Says `message` through VoiceOver whenever it appears or changes (iOS only:
 * on Android the element's live region already speaks, and announcing as
 * well would read it twice). Nothing for an empty message.
 */
export function useAnnounce(message: string | null | undefined): void {
  useEffect(() => {
    if (!message || Platform.OS !== "ios") return;
    AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
}

/**
 * Speaks a message without cutting off what the screen reader is saying:
 * queued behind it on iOS. Android has no queue option; TalkBack reads an
 * announcement after the current utterance on its own.
 */
export function announcePolite(message: string): void {
  if (!message) return;
  if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
  else AccessibilityInfo.announceForAccessibility(message);
}

/**
 * Announces items that arrive after the screen is open (a new chat message, a
 * new comment), politely. Items present on the first render are history and
 * stay quiet; `describe` returns null for an item that should not be spoken
 * (the user's own message). At most the last two new items are read, so a
 * burst of catch-up messages does not monologue.
 */
export function useAnnounceNew<T>(items: readonly T[], keyOf: (item: T) => string, describe: (item: T) => string | null): void {
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(items.map(keyOf));
      return;
    }
    const fresh: string[] = [];
    for (const item of items) {
      const k = keyOf(item);
      if (seen.current.has(k)) continue;
      seen.current.add(k);
      const text = describe(item);
      if (text) fresh.push(text);
    }
    for (const text of fresh.slice(-2)) announcePolite(text);
    // keyOf / describe are read fresh each run on purpose; only new items trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);
}

/**
 * Moves the screen reader to the element holding the returned ref whenever
 * `key` changes (not on the first render): a multi-step screen that swaps its
 * content in place otherwise leaves VoiceOver / TalkBack on a control that no
 * longer exists. Attach the ref to the new step's title.
 */
export function useFocusOnChange<T extends object>(key: unknown) {
  const ref = useRef<T>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    // After the new step has laid out, or the node does not exist yet.
    const id = setTimeout(() => {
      const node = ref.current ? findNodeHandle(ref.current as never) : null;
      if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 100);
    return () => clearTimeout(id);
  }, [key]);
  return ref;
}
