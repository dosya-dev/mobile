import { ApiError } from "@/api/errors";

/** The server may have done it, or not: the connection went before it could say. */
export const answerLost = (e: unknown): boolean => e instanceof ApiError && e.status === 0;

/** The file is in that folder already. A server from before the code says it only in words, and then it is a refusal like any other. */
export const isAlreadyThere = (e: unknown): boolean => e instanceof ApiError && e.data?.error_code === "same_place";

/**
 * Send a file to a folder. When the answer was lost it is asked for once more,
 * which is safe: a move that did happen answers "already there", and then the
 * file went.
 */
export async function sendMove(move: () => Promise<unknown>): Promise<void> {
  try {
    await move();
  } catch (e) {
    if (!answerLost(e)) throw e;
    try {
      await move();
    } catch (again) {
      if (!isAlreadyThere(again)) throw again;
    }
  }
}
