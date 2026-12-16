// Notices about changes to an approver credential (HGK-Approver APR-9): what changed, when and
// on which device. The text never carries a sign-in link, so a notice can't be used to phish.
import { notices } from "./db/schema";
import type { AppDb } from "./db/types";

export type NoticeKind = "credential_added" | "credential_removed";

const WHAT: Record<NoticeKind, string> = {
  credential_added: "A passkey was added to your account.",
  credential_removed: "A passkey was removed from your account.",
};

export async function recordNotice(
  db: AppDb,
  input: { userId: string; kind: NoticeKind; userAgent: string | null; now?: Date },
) {
  const now = input.now ?? new Date();
  const device = input.userAgent?.slice(0, 120) || "an unknown device";
  await db.insert(notices).values({
    userId: input.userId,
    kind: input.kind,
    // The demo has no mail or text service; the notice shows on the Passkeys page.
    channel: "in_app",
    text: `${WHAT[input.kind]} When: ${now.toISOString()}. Device: ${device}. If this wasn't you, contact the service administrator.`,
    createdAt: now,
  });
}
