import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requestMeta, requireJsonSession } from "@/lib/auth/request";
import { consumeEnrolmentCode } from "@/lib/auth/enrolment-codes";
import { verifyAndStorePasskey } from "@/lib/auth/registration";
import { consumeChallenge, enrolmentAllowed } from "@/lib/auth/webauthn";
import { passkeys } from "@/lib/db/schema";
import { getDb } from "@/lib/db/server";
import { passkeyEnrolmentOpen } from "@/lib/flags";
import { logEvent } from "@/lib/log";

const Body = z.object({ challenge_id: z.string().min(1).max(100), response: z.unknown() });

// Completes passkey enrolment: verifies the attestation with user verification
// required, stores the credential, and audits the result (controls W7, W12).
export async function POST(request: Request) {
  const auth = await requireJsonSession(request);
  if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { session, user } = auth.current;
  const db = getDb();
  const meta = requestMeta(request);
  const audit = (outcome: "executed" | "blocked", reason: string, extra = {}) =>
    logEvent(db, {
      route: "web",
      method: "POST",
      pathOrTool: "passkey_enrol",
      userId: user.id,
      sessionId: session.id,
      actorClass: session.loginActorClass,
      actorSignals: extra,
      outcome,
      reason,
      ...meta,
    });

  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });

  const challenge = await consumeChallenge(db, parsed.data.challenge_id, "register");
  if (!challenge || challenge.userId !== user.id || challenge.sessionId !== session.id) {
    await audit("blocked", "bad_challenge");
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  // This route enrols an account's first passkey, with an enrolment code (APR-5). Any later
  // passkey goes through the gated approver_credential_add action (APR-9), so a code for an
  // account that already has a passkey doesn't work here either.
  const codeId = challenge.nonce;
  const [existing] = await db
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(eq(passkeys.userId, user.id))
    .limit(1);
  if (!codeId || existing) {
    await audit("blocked", existing ? "gated_action_required" : "code_required");
    return NextResponse.json(
      { error: existing ? "gated_action_required" : "code_required" },
      { status: 403 },
    );
  }
  const check = enrolmentAllowed({
    open: passkeyEnrolmentOpen(),
    session,
    hasPasskeys: false,
    validCode: true,
  });
  if (!check.ok) {
    await audit("blocked", check.reason);
    return NextResponse.json({ error: check.reason }, { status: 403 });
  }

  const result = await verifyAndStorePasskey(db, {
    userId: user.id,
    response: parsed.data.response,
    expectedChallenge: challenge.challenge,
    usableFrom: null,
    alsoInTransaction: (tx) => consumeEnrolmentCode(tx, codeId, user.id),
  });
  if (!result.ok) {
    await audit("blocked", result.reason);
    return NextResponse.json(
      { error: result.reason === "code_invalid" ? "code_invalid" : "invalid" },
      { status: 400 },
    );
  }
  await audit("executed", "passkey_enrolled", {
    aaguid: result.aaguid,
    attestationFormat: result.fmt,
    via: "code",
  });
  return NextResponse.json({ ok: true, credential_id: result.credentialId });
}
