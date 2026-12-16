import { and, eq } from "drizzle-orm";
import { passkeys } from "@/lib/db/schema";
import { journeyAction } from "@/lib/journey/handler";
import { JourneyError } from "@/lib/journey/service";
import { recordNotice } from "@/lib/notices";

// approver_credential_remove (HGK-Approver APR-9; the reserved action, HGK-Policy 1.2): removes
// one of the account's passkeys. Critical, so an existing passkey must approve it. An account
// left with none recovers through an enrolment code (APR-5).
export async function DELETE(request: Request, ctx: { params: Promise<{ passkeyId: string }> }) {
  const { passkeyId } = await ctx.params;
  return journeyAction(request, {
    action: "approver_credential_remove",
    resourceId: passkeyId,
    errorPath: "/account/passkeys",
    run: async ({ db, userId }) => {
      const removed = await db
        .delete(passkeys)
        .where(and(eq(passkeys.id, passkeyId), eq(passkeys.userId, userId)))
        .returning({ id: passkeys.id });
      if (removed.length === 0) throw new JourneyError("not_found", "No such passkey");
      await recordNotice(db, {
        userId,
        kind: "credential_removed",
        userAgent: request.headers.get("user-agent"),
      });
      return { redirect: "/account/passkeys", json: { removed: passkeyId } };
    },
  });
}
