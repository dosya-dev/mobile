import { apiRequest } from "@/api";
import { getDisplayVersion } from "@/lib/appVersion";

// Typed wrappers over /api/feedback/*. Nothing here reaches analytics or Sentry:
// what people type stays between them and us.

export type FeedbackTopic = "idea" | "annoying" | "love" | "other";
export type ExitContext = "cancel" | "cancel_trial" | "delete_account";
export type ExitReason = "too_expensive" | "too_slow" | "missing_feature" | "switching" | "not_using" | "other";

export interface ClientQuestion {
  id: string;
  type: "score" | "choice" | "text";
  prompt: string;
  options?: { id: string; label: string }[];
  allow_other?: boolean;
}

export interface ClientSurvey {
  id: string;
  questions: ClientQuestion[];
}

export interface SurveyAnswer {
  question_id: string;
  score?: number;
  choice?: string;
  text?: string;
}

const PLATFORM = "mobile";

/** The same version string the report-a-problem diagnostics carry. */
const appVersion = () => getDisplayVersion() ?? undefined;

const post = (path: string, body: unknown) => apiRequest<unknown>(path, { method: "POST", body });

/** Rejects with ApiError: 400, 429 (rate limit) or 503 (feedback paused). */
export async function sendFeedback(input: { topic?: FeedbackTopic; body: string; locale: string }): Promise<void> {
  await post("/api/feedback", { ...input, platform: PLATFORM, app_version: appVersion() });
}

/** Fire and forget: a failed exit note must never get in the way of the delete. */
export function sendExitReason(input: { context: ExitContext; reason: ExitReason; detail?: string }): void {
  try {
    post("/api/feedback/exit", { ...input, platform: PLATFORM, app_version: appVersion() }).catch(() => { /* optional */ });
  } catch { /* optional */ }
}

export async function fetchSurvey(locale?: string): Promise<ClientSurvey | null> {
  const q = new URLSearchParams({ platform: PLATFORM });
  if (locale) q.set("locale", locale);
  const res = await apiRequest<{ ok: boolean; survey: ClientSurvey | null }>(`/api/feedback/survey?${q}`);
  return res.survey ?? null;
}

export async function markShown(id: string): Promise<boolean> {
  const res = await post(`/api/feedback/survey/${encodeURIComponent(id)}/shown`, { platform: PLATFORM });
  return (res as { ok?: boolean }).ok === true;
}

export async function answerSurvey(id: string, answers: SurveyAnswer[]): Promise<void> {
  await post(`/api/feedback/survey/${encodeURIComponent(id)}/answer`, { answers });
}

export async function skipSurvey(id: string): Promise<void> {
  await post(`/api/feedback/survey/${encodeURIComponent(id)}/skip`, {});
}
