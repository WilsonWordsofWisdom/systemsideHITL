// Attested authenticators for critical actions (HGK-Approver APR-8). A software passkey an
// agent controls signs real assertions, so only what made the credential tells it apart.
// At registration we keep the attestation certificate's public key (the leaf of `x5c`);
// at approval we check it against the trust anchors in force then, so removing an anchor
// from the policy stops its credentials approving critical actions at once.
import { X509Certificate, createPublicKey } from "node:crypto";
import { decodeAttestationObject } from "@simplewebauthn/server/helpers";
import { TEST_ATTESTATION_ANCHOR } from "../hgk-test/attestation-anchor";
import { testModeOn } from "../hgk-test/mode";
import { fromBase64Url, toBase64Url } from "../auth/webauthn";

export interface TrustAnchor {
  name: string;
  publicKeyPem: string;
}

const spki = (pem: string) =>
  toBase64Url(createPublicKey(pem).export({ type: "spki", format: "der" }));

// The public key of the first certificate in a full attestation's `x5c`, or null for `none`,
// self-attestation and anything without a certificate chain.
export function attestationLeafKey(attestationObject: string): string | null {
  try {
    const decoded = decodeAttestationObject(fromBase64Url(attestationObject));
    const x5c = decoded.get("attStmt").get("x5c");
    if (!Array.isArray(x5c) || x5c.length === 0) return null;
    const leaf = new X509Certificate(Buffer.from(x5c[0]));
    return toBase64Url(leaf.publicKey.export({ type: "spki", format: "der" }));
  } catch {
    return null;
  }
}

// The anchors the service trusts now: the policy's (gate.attestation_trust_anchors), plus the
// suite's test key in test mode only.
export function activeAnchors(declared: TrustAnchor[], testMode = testModeOn()) {
  return testMode ? [...declared, TEST_ATTESTATION_ANCHOR] : declared;
}

// The anchor a stored credential's attestation key matches, or null (not trusted).
export function trustedAnchor(storedKey: string | null, anchors: TrustAnchor[]): string | null {
  if (!storedKey) return null;
  return anchors.find((a) => spki(a.publicKeyPem) === storedKey)?.name ?? null;
}
