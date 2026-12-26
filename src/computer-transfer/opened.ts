import { LINK_PREFIX } from "./link";

/** Whether a computer's code started the app: the phone's camera opens the app with it. */
let started = false;

/** Every link the app is opened with comes past here, before it is a route. */
export function noteOpenedLink(url: string, initial: boolean): void {
  if (initial && url.startsWith(LINK_PREFIX)) started = true;
}

/** True once, for a start by a code. */
export function startedByCode(): boolean {
  const was = started;
  started = false;
  return was;
}
