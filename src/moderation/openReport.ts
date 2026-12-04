import { router } from "expo-router";
import type { ReportTargetType } from "./api";

export interface ReportTarget {
  type: ReportTargetType;
  id: string;
  workspaceId?: string | null;
  reportedUserId?: string | null;
  /** What the user saw: the file name, or an excerpt of the comment. */
  name?: string | null;
}

/** Route params carry strings only; empty means absent. */
export function reportParams(target: ReportTarget): Record<string, string> {
  const params: Record<string, string> = { type: target.type, id: target.id };
  if (target.workspaceId) params.workspaceId = target.workspaceId;
  if (target.reportedUserId) params.userId = target.reportedUserId;
  if (target.name) params.name = target.name.slice(0, 300);
  return params;
}

/** Opens the report screen (app/report.tsx) for one thing another person shared. */
export function openReport(target: ReportTarget): void {
  router.push({ pathname: "/report", params: reportParams(target) });
}
