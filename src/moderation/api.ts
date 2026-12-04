import { apiRequest } from "@/api";
import type { MessageKey } from "@/i18n/keys";

/**
 * Report and block (App Review Guideline 1.2): anything another person put in
 * front of you can be reported, and the person can be blocked.
 *
 * The server filters a blocked person's comments, shares and invites out of
 * every list, so after a block the caller only refetches what it shows.
 */

export type ReportTargetType = "file" | "folder" | "comment" | "share";

export const REPORT_REASONS = [
  "illegal", "csam", "malware", "phishing", "harassment", "hate",
  "sexual", "privacy", "copyright", "spam", "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Holds keys, not text: the label is looked up when the row renders. */
export const REPORT_REASON_LABEL: Record<ReportReason, MessageKey> = {
  illegal: "moderation.label.reasonIllegal",
  csam: "moderation.label.reasonCsam",
  malware: "moderation.label.reasonMalware",
  phishing: "moderation.label.reasonPhishing",
  harassment: "moderation.label.reasonHarassment",
  hate: "moderation.label.reasonHate",
  sexual: "moderation.label.reasonSexual",
  privacy: "moderation.label.reasonPrivacy",
  copyright: "moderation.label.reasonCopyright",
  spam: "moderation.label.reasonSpam",
  other: "moderation.label.reasonOther",
};

export const REPORT_DETAILS_MAX = 5000;

export interface ReportInput {
  target_type: ReportTargetType;
  target_id: string;
  workspace_id?: string;
  reported_user_id?: string;
  /** What the user saw: the file name, or an excerpt of the comment. */
  target_name?: string;
  reason: ReportReason;
  details?: string;
}

export async function submitReport(input: ReportInput): Promise<{ reference: string | null }> {
  const res = await apiRequest<{ ok: true; reference?: string }>("/api/reports", {
    method: "POST",
    body: input,
  });
  return { reference: res.reference ?? null };
}

export interface BlockedPerson {
  id: string;
  name: string | null;
  email: string | null;
  avatar_url: string | null;
  created_at: number;
}

export const BLOCKS_KEY = ["me", "blocks"] as const;

export async function listBlocks(): Promise<BlockedPerson[]> {
  const res = await apiRequest<{ ok: true; blocks?: BlockedPerson[] }>("/api/me/blocks");
  return res.blocks ?? [];
}

/** A person by id, or the inviter behind an invitation token. */
export type BlockTarget = { user_id: string } | { invite_token: string };

export async function blockPerson(target: BlockTarget): Promise<void> {
  await apiRequest<{ ok: true }>("/api/me/blocks", { method: "POST", body: target });
}

export async function unblockPerson(userId: string): Promise<void> {
  await apiRequest<{ ok: true }>(`/api/me/blocks/${encodeURIComponent(userId)}`, { method: "DELETE" });
}
