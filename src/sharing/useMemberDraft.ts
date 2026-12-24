/**
 * The edit a share sheet is making: everyone in the workspace, the people and
 * their roles. Shared by the photo album sheet and the music sheet, by the
 * same rules as web (apps/web/src/hooks/use-member-draft.ts).
 *
 * Until the first change it shows the newest stored list, so a list that
 * arrives while the sheet is open is taken over. From the first change on it
 * stays as the person made it, together with `base`, the list it was made on.
 * A save sends both (PUT .../members), and the server applies only what was
 * changed here: a sheet open since before somebody was removed cannot bring
 * them back. A sheet sends everybody who was not taken off in it, also people
 * whose names it does not know: they may have joined a moment ago. Who has left
 * the workspace is the server's to know, it drops their rows itself.
 */
import { useMemo, useState } from "react";
import { ApiError } from "@/api";
import type { MessageKey } from "@/i18n/keys";

export type ShareRole = "viewer" | "contributor" | "editor";

/** One row of a member list, as the server takes it. */
export interface ShareMember { principal_type: "user" | "workspace"; principal_id: string; role: ShareRole }

interface Draft {
  base: ShareMember[];
  everyone: boolean;
  /** The people on the list, by user id. */
  picked: Map<string, ShareRole>;
}

const draftOf = (stored: readonly ShareMember[]): Draft => ({
  base: stored.map(({ principal_type, principal_id, role }) => ({ principal_type, principal_id, role })),
  everyone: stored.some((m) => m.principal_type === "workspace"),
  picked: new Map(stored.filter((m) => m.principal_type === "user").map((m) => [m.principal_id, m.role])),
});

/** The same changes on a newer list, by the server's rules: off stays off, added stays added, a new role goes only to somebody still on it. */
function onto(stored: readonly ShareMember[], d: Draft): Draft {
  const before = draftOf(d.base);
  const next = draftOf(stored);
  for (const id of before.picked.keys()) if (!d.picked.has(id)) next.picked.delete(id);
  for (const [id, role] of d.picked) {
    const had = before.picked.get(id);
    if (!had || (had !== role && next.picked.has(id))) next.picked.set(id, role);
  }
  // The switch as it was set here; untouched, it is what the newer list says.
  return d.everyone === before.everyone ? next : { ...next, everyone: d.everyone };
}

/**
 * Why the server did not take a list (400): the sentence to show, and the people it did not find in the workspace.
 * `full` is the caller's sentence for a list with no place left; no sentence means only the server's own words say why.
 * Null for any other failure: the same save can simply go out again.
 */
export function memberRefusal(err: unknown, full: MessageKey): { reason: MessageKey | null; gone: string[] } | null {
  if (!(err instanceof ApiError) || err.status !== 400) return null;
  const ids = err.data?.user_ids;
  const gone = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  if (gone.length > 0) return { reason: "sharing.error.someoneOnThisListIsNoLongerInThisWorkspace", gone };
  return { reason: err.code === "too_many_members" ? full : null, gone };
}

/**
 * `stored` is the newest list known. The caller shows no sheet while none has loaded.
 * While `saving` nothing changes: the sheet closes when the save is done, and a tick made meanwhile would be lost with it.
 */
export function useMemberDraft(visible: boolean, stored: readonly ShareMember[], saving: boolean) {
  const [edit, setEdit] = useState<Draft | null>(null);

  // Every opening starts over from the stored list (adjusted during render, as MergeSheet does).
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setEdit(null);
  }

  const newest = useMemo(() => draftOf(stored), [stored]);
  const change = (patch: (d: Draft) => Partial<Draft>) => {
    if (saving) return;
    setEdit((prev) => {
      const from = prev ?? newest;
      return { ...from, ...patch(from) };
    });
  };

  return {
    ...(edit ?? newest),
    setEveryone: (everyone: boolean) => change(() => ({ everyone })),
    /** Give one person a role, or null to take them off the list. */
    setPerson: (id: string, role: ShareRole | null) => change((d) => {
      const picked = new Map(d.picked);
      if (role === null) picked.delete(id); else picked.set(id, role);
      return { picked };
    }),
    /**
     * The server refused the list made on `base`: take off who is `gone`, and go on from the list as it is now (`read`).
     * What was changed here, also while that was on its way, stays changed on top of it.
     */
    goOn: (base: ShareMember[], gone: string[], read: Promise<readonly ShareMember[] | undefined>) => {
      if (gone.length > 0) setEdit((prev) => {
        const from = prev ?? newest;
        return { ...from, picked: new Map([...from.picked].filter(([id]) => !gone.includes(id))) };
      });
      // Another base means another opening, which started from a newer list anyway.
      read.then((now) => { if (now) setEdit((prev) => (prev?.base === base ? onto(now, prev) : prev)); }, () => {});
    },
  };
}
