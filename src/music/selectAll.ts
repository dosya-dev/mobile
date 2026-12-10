/**
 * "Select all" in the Add songs sheet: the tri-state of the control and how
 * many songs of the current search may still be ticked before the list is at
 * its song limit (MUSIC_LIST_MAX_ITEMS). Same rule as the web and desktop pickers.
 */
import { MUSIC_LIST_MAX_ITEMS } from "./api";

export type SelectAllState = "none" | "some" | "all";

export interface SelectAllModel {
  state: SelectAllState;
  /** How many songs of this search may be ticked in all (the list's free room less ticks from other searches). */
  room: number;
  /** How many songs of this search are ticked now. */
  ticked: number;
}

/**
 * `matchIds`: the songs of the current search loaded so far that are not in
 * the list. `complete`: no page of the search is left unread. "all" also when
 * nothing more fits: every song that can still go in is ticked.
 */
export function selectAllModel(
  matchIds: readonly string[],
  complete: boolean,
  isPicked: (id: string) => boolean,
  pickedElsewhere: number,
  existingCount: number,
): SelectAllModel {
  const room = Math.max(0, MUSIC_LIST_MAX_ITEMS - existingCount - pickedElsewhere);
  let ticked = 0;
  for (const id of matchIds) if (isPicked(id)) ticked++;
  const all = ticked > 0 && ((complete && ticked === matchIds.length) || ticked >= room);
  return { state: ticked === 0 ? "none" : all ? "all" : "some", room, ticked };
}
