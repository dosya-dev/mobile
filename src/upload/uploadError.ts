import en from "@/i18n/messages/en.json";
import { makeT, type Messages, type T } from "@/i18n/translator";
import type { MessageKey } from "@/i18n/keys";
import type { UploadItem } from "./types";

const english = makeT("en", en as Messages, en as Messages);

/** The `error` and `errorMessage` fields for a failure worded by one of our catalog messages. */
export function errorFields(key: MessageKey, values?: Record<string, string | number>): Pick<UploadItem, "error" | "errorMessage"> {
  return { error: english(key, values), errorMessage: { key, values } };
}

/** The error text of a failed item, in the language chosen now. */
export function itemErrorText(item: Pick<UploadItem, "error" | "errorMessage">, t: T): string | undefined {
  const m = item.errorMessage;
  // Only while it still describes `error` (a later failure replaces `error` alone).
  return m && english(m.key, m.values) === item.error ? t(m.key, m.values) : item.error;
}

/**
 * An upload that failed on an HTTP answer.
 *
 * The message is shown to the person, so it is worded in the language chosen at
 * the time. The controller decides whether to retry from `status`, never from
 * the wording: a translated message must not stop a 5xx from being retried.
 * `status` is null when the message is the server's own text (shown as sent),
 * which the controller reads by its words. The one-request way hands over the
 * status of a 5xx with the server's text too: it is retried whatever it says.
 */
export class UploadHttpError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = "UploadHttpError";
    this.status = status;
  }
}

/**
 * An upload that ended without any answer from the server.
 *
 * `local` when the phone could not read the file, so nothing went out. If not,
 * the connection broke and nobody knows whether the file arrived. The controller
 * retries that whatever the message says: the system's own words differ from
 * phone to phone, and ours are translated.
 */
export class NoAnswerError extends Error {
  readonly local: boolean;
  constructor(message: string, local: boolean) {
    super(message);
    this.name = "NoAnswerError";
    this.local = local;
  }
}
