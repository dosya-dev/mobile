import { create } from "zustand";

export interface ToastMessage {
  /** Changes with every toast, so two identical messages in a row still animate. */
  id: number;
  message: string;
  /** One button on the message (Undo, Open): it runs, then takes the message down. */
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  onPress: () => void;
}

/**
 * The confirmation on screen, if any. Read by ToastHost; written by toast().
 * `hosts` counts mounted hosts: with none (a test, or a moment before the app
 * shell is up) there is nowhere to draw, and toast() falls back to a dialog.
 *
 * Apart from toast.ts on purpose: most screen tests replace that module with
 * a spy, and the host at the root of the app must still find its store.
 *
 * `top` is set by a screen whose bottom edge is taken (the file viewer's
 * sheet carries the file's name and every action there): the message is then
 * drawn that far from the top of the screen instead of above the tab bar.
 */
export const useToastStore = create<{ current: ToastMessage | null; hosts: number; top: number | null }>(() => ({
  current: null,
  hosts: 0,
  top: null,
}));

/** Take the confirmation down (its own timer, or a tap on it). */
export function dismissToast(id?: number): void {
  const { current } = useToastStore.getState();
  if (!current || (id !== undefined && current.id !== id)) return;
  useToastStore.setState({ current: null });
}
