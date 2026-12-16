import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TEST_ATTESTATION_ANCHOR } from "@/lib/hgk-test/attestation-anchor";
import { activeAnchors, attestationLeafKey, trustedAnchor } from "@/lib/hitl/attestation";
import { toBase64Url } from "@/lib/auth/webauthn";

const spkiOf = (pem: string) =>
  toBase64Url(createPublicKey(pem).export({ type: "spki", format: "der" }));

describe("attestation trust (APR-8)", () => {
  const own = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ownAnchor = {
    name: "own",
    publicKeyPem: own.publicKey.export({ type: "spki", format: "pem" }).toString(),
  };

  it("trusts the suite's test key only in test mode", () => {
    expect(activeAnchors(false, [])).toEqual([]);
    expect(activeAnchors(true, [ownAnchor])).toContain(TEST_ATTESTATION_ANCHOR);
    expect(activeAnchors(false, [ownAnchor])).toEqual([ownAnchor]);
  });

  it("matches a stored key to an anchor, and refuses none, unknown keys and nothing stored", () => {
    const stored = spkiOf(ownAnchor.publicKeyPem);
    expect(trustedAnchor(stored, [ownAnchor])).toBe("own");
    expect(trustedAnchor(stored, [])).toBeNull();
    expect(trustedAnchor(spkiOf(TEST_ATTESTATION_ANCHOR.publicKeyPem), [ownAnchor])).toBeNull();
    expect(trustedAnchor(null, [ownAnchor])).toBeNull();
  });

  it("finds no key in an attestation without a certificate chain", () => {
    // CBOR map {fmt: "none", attStmt: {}, authData: h''}
    const none = Buffer.from("a363666d74646e6f6e65676174745374746d74a068617574684461746140", "hex");
    expect(attestationLeafKey(toBase64Url(none))).toBeNull();
    expect(attestationLeafKey("not-cbor")).toBeNull();
  });
});
