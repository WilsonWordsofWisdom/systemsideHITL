// Verifying a passkey registration and storing the credential, shared by the first-passkey route
// (an enrolment code, APR-5) and the gated approver_credential_add action (APR-9).
import { verifyRegistrationResponse, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { appConfig } from "../app";
import { passkeys } from "../db/schema";
import type { AppDb } from "../db/types";
import { attestationLeafKey } from "../hitl/attestation";
import { toBase64Url } from "./webauthn";

// The stored credential's ID and details, or null when the response doesn't verify.
export async function verifyAndStorePasskey(
  db: AppDb,
  input: {
    userId: string;
    response: unknown;
    expectedChallenge: string;
    // When the credential can first approve; null for the first passkey.
    usableFrom: Date | null;
    // Runs in the same transaction as the insert, e.g. using up an enrolment code. Returning
    // false rolls the insert back.
    alsoInTransaction?: (tx: AppDb) => Promise<boolean>;
  },
) {
  const { appOrigin, rpId } = appConfig();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response as RegistrationResponseJSON,
      expectedChallenge: input.expectedChallenge,
      expectedOrigin: appOrigin,
      expectedRPID: rpId,
      requireUserVerification: true,
    });
  } catch {
    return { ok: false as const, reason: "verification_failed" };
  }
  if (!verification.verified) return { ok: false as const, reason: "verification_failed" };

  const { credential, aaguid, fmt } = verification.registrationInfo;
  const stored = await db.transaction(async (tx) => {
    if (input.alsoInTransaction && !(await input.alsoInTransaction(tx as unknown as AppDb))) {
      return false;
    }
    await tx.insert(passkeys).values({
      userId: input.userId,
      credentialId: credential.id,
      publicKey: toBase64Url(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      aaguid,
      attestationFormat: fmt,
      attestationKey: attestationLeafKey(
        (input.response as RegistrationResponseJSON).response.attestationObject,
      ),
      usableFrom: input.usableFrom,
    });
    return true;
  });
  if (!stored) return { ok: false as const, reason: "code_invalid" };
  return { ok: true as const, credentialId: credential.id, aaguid, fmt };
}
