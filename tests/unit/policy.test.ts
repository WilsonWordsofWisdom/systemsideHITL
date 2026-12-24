// Policy engine (controls C2, C4; J07 "unlisted mutating action is denied").
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ACTOR_CLASSES,
  POLICY_PATH,
  RESERVED_ACTIONS,
  getPolicy,
  parsePolicy,
} from "@/lib/hitl/policy";

// The spec's table (section 7), which the policy file must match exactly.
const EXPECTED: Record<string, string[]> = {
  //                   human   declared suspected unknown
  create_draft: ["allow", "allow", "allow", "allow"],
  update_draft: ["allow", "allow", "allow", "allow"],
  attach_document: ["allow", "allow", "allow", "allow"],
  submit_application: ["gate", "gate", "gate", "gate"],
  pay_fee: ["gate", "gate", "gate", "gate"],
  recovery_change: ["gate", "deny", "deny", "gate"],
  approver_credential_add: ["gate", "deny", "deny", "gate"],
  approver_credential_remove: ["gate", "deny", "deny", "gate"],
  delete_application: ["gate", "gate", "deny", "gate"],
  delete_application_json: ["gate", "gate", "deny", "gate"],
};

const source = readFileSync(POLICY_PATH, "utf8");

describe("policy file", () => {
  const policy = getPolicy();

  it("matches the full action x actor matrix", () => {
    expect(Object.keys(policy.data.actions).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const [action, row] of Object.entries(EXPECTED)) {
      ACTOR_CLASSES.forEach((actor, i) => {
        expect(policy.decide(action, actor), `${action} / ${actor}`).toBe(row[i]);
      });
    }
  });

  it("gates every high-risk action for humans too", () => {
    for (const action of [
      "submit_application",
      "pay_fee",
      "recovery_change",
      "delete_application",
    ]) {
      expect(policy.decide(action, "human")).toBe("gate");
    }
  });

  it("denies an unlisted action for every actor (C4)", () => {
    for (const actor of ACTOR_CLASSES) expect(policy.decide("transfer_funds", actor)).toBe("deny");
  });

  it("allows only the explicitly read-only actions without a row", () => {
    expect(policy.decide("list_applications", "suspected_agent")).toBe("allow");
    expect(policy.isListed("get_application")).toBe(true);
    expect(policy.isListed("transfer_funds")).toBe(false);
  });

  it("marks the reserved actions critical and keeps the TTL at 10 minutes or less", () => {
    for (const action of RESERVED_ACTIONS) expect(policy.isCritical(action), action).toBe(true);
    expect(policy.isCritical("pay_fee")).toBe(false);
    expect(policy.data.gate.ttl_seconds).toBeLessThanOrEqual(600);
  });
});

describe("invalid policy fails to load", () => {
  const broken: [string, string][] = [
    ["malformed YAML", "version: 1\nactions: [unclosed"],
    ["unknown decision", source.replace("pay_fee: { human: gate", "pay_fee: { human: maybe")],
    ["missing actor class", source.replace(", unknown: allow }", " }")],
    ["TTL over 10 minutes", source.replace("ttl_seconds: 600", "ttl_seconds: 601")],
    ["read-only and listed", source.replace("  - get_contact", "  - pay_fee")],
    ["critical without a row", source.replace("  - recovery_change", "  - transfer_funds")],
    ["unknown top-level key", `${source}\ndefault: allow\n`],
    ["the old gate.methods field", source.replace("profiles: [webauthn]", "methods: [passkey]")],
    ["no profiles", source.replace("profiles: [webauthn]", "profiles: []")],
    ["an unknown profile", source.replace("profiles: [webauthn]", "profiles: [passkey]")],
    [
      "a trust anchor without a name",
      source.replace(
        "attestation_trust_anchors: []",
        "attestation_trust_anchors: [{ public_key_pem: '-----BEGIN PUBLIC KEY-----' }]",
      ),
    ],
  ];
  it.each(broken)("%s", (_name, text) => {
    expect(text).not.toBe(source);
    expect(() => parsePolicy(text)).toThrow();
  });
});

describe("attestation trust anchors (APR-8)", () => {
  it("lists none by default, and reads the ones the policy declares", () => {
    expect(parsePolicy(source).attestationAnchors()).toEqual([]);
    const declared = source.replace(
      "attestation_trust_anchors: []",
      "attestation_trust_anchors:\n    - name: key-a\n      public_key_pem: '-----BEGIN PUBLIC KEY-----'",
    );
    expect(parsePolicy(declared).attestationAnchors()).toEqual([
      { name: "key-a", publicKeyPem: "-----BEGIN PUBLIC KEY-----" },
    ]);
  });
});

describe("POL-1: start-up refuses a loosening policy", () => {
  it("a class looser than unknown", () => {
    // pay_fee is gate for every class: make `unknown` stricter than `human`.
    const text = source.replace(
      "pay_fee: { human: gate, declared_agent: gate, suspected_agent: gate, unknown: gate }",
      "pay_fee: { human: gate, declared_agent: gate, suspected_agent: gate, unknown: deny }",
    );
    expect(text).not.toBe(source);
    expect(() => parsePolicy(text)).toThrow(/looser than unknown/);
  });

  it("each of the three reserved actions is required, critical and never allowed", () => {
    for (const action of RESERVED_ACTIONS) {
      const row = new RegExp(`^  ${action}:(?: .*)?\\n(?:    .*\\n)?`, "m");
      expect(() => parsePolicy(source.replace(row, ""))).toThrow(
        /no policy row|missing from actions/,
      );
      expect(() => parsePolicy(source.replace(`  - ${action}\n`, ""))).toThrow(/not critical/);
      const allowed = source.replace(
        new RegExp(`(^  ${action}:\\s+\\{ human: )gate`, "m"),
        "$1allow",
      );
      expect(allowed).not.toBe(source);
      expect(() => parsePolicy(allowed)).toThrow(/allow|looser/);
    }
  });

  it("profilesFor uses the action's own list, else the default", () => {
    const text = source.replace(
      "    delete_application_json: [oidc]",
      "    delete_application_json: [oidc]\n    pay_fee: [oidc]",
    );
    const p = parsePolicy(text);
    expect(p.profilesFor("pay_fee")).toEqual(["oidc"]);
    expect(p.profilesFor("delete_application_json")).toEqual(["oidc"]);
    expect(p.profilesFor("submit_application")).toEqual(["webauthn"]);
  });
});
