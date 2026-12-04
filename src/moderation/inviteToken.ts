import type { InboxItem } from "@/notifications/inbox";

/**
 * The invitation token behind a team_invite_received inbox row. The server
 * links it as "/invite/<token>"; POST /api/me/blocks takes the token and finds
 * the inviter itself, so the client never needs the inviter's id.
 */
export function inviteTokenOf(item: Pick<InboxItem, "type" | "link_path">): string | null {
  if (item.type !== "team_invite_received") return null;
  const m = item.link_path?.match(/^\/invite\/([^/?#]+)\/?$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}
