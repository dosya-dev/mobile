import { useCallback, useEffect, useRef, useState } from "react";
import { useIsFocused } from "@react-navigation/native";
import { getItem, setItem } from "@/lib/keychain";
import { useLocale } from "@/lib/i18n";
import { useMe } from "@/profile/hooks";
import { useUploadStore } from "@/upload/store";
import { useBackupRun } from "@/backup/runState";
import { fetchSurvey, markShown, answerSurvey, skipSurvey, type ClientSurvey, type SurveyAnswer } from "./api";

const LAST_FETCH_KEY = "dosya.survey.lastFetch";
const FETCH_EVERY_MS = 6 * 60 * 60 * 1000;
const IDLE_MS = 20_000;

export interface UseSurveyOptions {
  now?: () => number;
  idleMs?: number;
}

/**
 * Decides when to ask the API for a survey and when to show it. One request per
 * launch and at most every 6 h; the sheet appears after `idleMs` on the Files
 * tab with no upload or backup running, once per session. The API's `shown`
 * call has the last word: a false answer shows nothing.
 *
 * The PIN lock needs no flag here: AppLockGate renders the app's children only
 * while it is open, so locking unmounts this hook and its timer with it.
 */
export function useSurvey({ now = Date.now, idleMs = IDLE_MS }: UseSurveyOptions = {}) {
  const { locale } = useLocale();
  const me = useMe().data;
  const enabled = !!me && me.features?.feedback !== false;
  const uploading = useUploadStore((s) => s.items.some((i) => i.status === "uploading" || i.status === "queued"));
  const backingUp = useBackupRun((s) => s.phase !== "idle");
  const busy = uploading || backingUp;

  const focused = useIsFocused();

  const [pending, setPending] = useState<ClientSurvey | null>(null);
  const [shown, setShown] = useState<ClientSurvey | null>(null);
  const shownThisSession = useRef(false);
  const nowRef = useRef(now);
  useEffect(() => { nowRef.current = now; });

  // Fetch: once on launch (6 h apart at most). The request is never cancelled by
  // a re-run; lastFetch is stamped only after a response, so a lost request is
  // retried on the next launch.
  const mounted = useRef(false);
  const inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!enabled || pending || shownThisSession.current || inFlight.current) return;
    inFlight.current = true;
    void (async () => {
      try {
        try {
          const last = Number(await getItem(LAST_FETCH_KEY));
          if (last && nowRef.current() - last < FETCH_EVERY_MS) return;
        } catch { /* storage unreadable: fall through and ask */ }
        const s = await fetchSurvey(locale);
        try { await setItem(LAST_FETCH_KEY, String(nowRef.current())); } catch { /* optional */ }
        if (mounted.current && s) setPending(s);
      } catch { /* optional */ } finally {
        inFlight.current = false;
      }
    })();
  }, [enabled, pending, locale]);

  // Idle wait: restarts when the tab loses focus or an upload or backup starts.
  useEffect(() => {
    if (!pending || shownThisSession.current || !focused || busy) return;
    const timer = setTimeout(async () => {
      shownThisSession.current = true;
      let ok = false;
      try { ok = await markShown(pending.id); } catch { /* treat as not shown */ }
      if (!mounted.current) return;
      setPending(null);
      if (ok) setShown(pending);
    }, idleMs);
    return () => clearTimeout(timer);
  }, [pending, focused, busy, idleMs]);

  const onAnswer = useCallback(async (answers: SurveyAnswer[]) => {
    if (!shown) return;
    const id = shown.id;
    setShown(null);
    try { await answerSurvey(id, answers); } catch { /* best effort: the sheet is already gone */ }
  }, [shown]);

  /** Skip, optionally keeping what was already answered (earlier questions of a multi-question survey). */
  const onSkip = useCallback(async (answers: SurveyAnswer[] = []) => {
    if (!shown) return;
    const id = shown.id;
    setShown(null);
    if (answers.length) { try { await answerSurvey(id, answers); } catch { /* best effort */ } }
    try { await skipSurvey(id); } catch { /* best effort */ }
  }, [shown]);

  return { survey: shown, onAnswer, onSkip };
}
