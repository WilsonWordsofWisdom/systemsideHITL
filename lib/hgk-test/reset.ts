// Test-mode "reset" hook: returns one test account and its test data to their starting state.
// Scope "all" also removes the approver passkeys (so the suite's fresh virtual authenticator
// can enrol a first one, APR-5); "tickets" keeps them. The audit log (request_log) is kept
// (AUD-4). Sessions are kept, so the suite stays signed in between tests. Rate-limit counters
// are cleared for everyone, because the suite's requests share one network address (CORE-15).
import { eq } from "drizzle-orm";
import {
  applications,
  hitlTickets,
  notices,
  passkeyEnrolmentCodes,
  passkeys,
  rateLimits,
  users,
  webauthnChallenges,
} from "../db/schema";
import { seedApplications } from "../db/seed-data";
import type { AppDb } from "../db/types";

export type ResetScope = "all" | "tickets";

export async function resetTestAccount(db: AppDb, userId: string, scope: ResetScope = "all") {
  await db.transaction(async (tx) => {
    await tx.delete(hitlTickets).where(eq(hitlTickets.userId, userId));
    await tx.delete(webauthnChallenges).where(eq(webauthnChallenges.userId, userId));
    await tx.delete(passkeyEnrolmentCodes).where(eq(passkeyEnrolmentCodes.userId, userId));
    await tx.delete(notices).where(eq(notices.userId, userId));
    await tx.delete(rateLimits);
    if (scope === "all") await tx.delete(passkeys).where(eq(passkeys.userId, userId));
    // The data the gated actions use, as the seed has it.
    await tx.delete(applications).where(eq(applications.userId, userId));
    const own = seedApplications.filter((a) => a.userId === userId);
    if (own.length > 0) await tx.insert(applications).values(own);
    await tx.update(users).set({ phone: null, recoveryEmail: null }).where(eq(users.id, userId));
  });
}
