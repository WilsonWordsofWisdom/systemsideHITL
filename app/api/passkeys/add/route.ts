import { consumeChallenge } from "@/lib/auth/webauthn";
import { verifyAndStorePasskey } from "@/lib/auth/registration";
import { passkeyEnrolmentOpen } from "@/lib/flags";
import { getPolicy } from "@/lib/hitl/policy";
import { journeyAction } from "@/lib/journey/handler";
import { JourneyError } from "@/lib/journey/service";
import { recordNotice } from "@/lib/notices";

// approver_credential_add (HGK-Approver APR-9; the reserved action, HGK-Policy 1.2): adds a
// passkey to an account that already has one. Critical, so an existing passkey must approve it.
// The body is what /api/passkeys/register/options asked for: `challenge_id` and the browser's
// registration `response`. The new passkey can't approve until its cooling-off period ends.
export function POST(request: Request) {
  return journeyAction(request, {
    action: "approver_credential_add",
    errorPath: "/account/passkeys",
    run: async ({ db, userId, sessionId, body }) => {
      if (!passkeyEnrolmentOpen()) throw new JourneyError("invalid_state", "Enrolment is closed");
      const challenge = await consumeChallenge(db, body.challenge_id ?? "", "register");
      if (!challenge || challenge.userId !== userId || challenge.sessionId !== sessionId) {
        throw new JourneyError("invalid_input", "Start adding the passkey again");
      }
      let response: unknown;
      try {
        response = JSON.parse(body.response ?? "");
      } catch {
        throw new JourneyError("invalid_input", "No registration response");
      }
      const wait = getPolicy().credentialCoolingOffSeconds();
      const result = await verifyAndStorePasskey(db, {
        userId,
        response,
        expectedChallenge: challenge.challenge,
        usableFrom: wait > 0 ? new Date(Date.now() + wait * 1000) : null,
      });
      if (!result.ok) throw new JourneyError("invalid_input", "The passkey didn't verify");
      await recordNotice(db, {
        userId,
        kind: "credential_added",
        userAgent: request.headers.get("user-agent"),
      });
      return { redirect: "/account/passkeys", json: { credential_id: result.credentialId } };
    },
  });
}
