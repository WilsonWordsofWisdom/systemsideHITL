// Policy engine (spec section 7, controls C2-C4). The YAML is parsed and
// validated once; an invalid file throws, so the server fails to boot rather
// than run with a partial policy.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const ACTOR_CLASSES = ["human", "declared_agent", "suspected_agent", "unknown"] as const;
export type ActorClassName = (typeof ACTOR_CLASSES)[number];
export type Decision = "allow" | "gate" | "deny";

const decision = z.enum(["allow", "gate", "deny"]);
const row = z.strictObject({
  human: decision,
  declared_agent: decision,
  suspected_agent: decision,
  unknown: decision,
});

const profiles = z.array(z.enum(["webauthn", "oidc", "ciba"])).min(1);

const PolicyFile = z.strictObject({
  version: z.number().int(),
  read_only: z.array(z.string()),
  actions: z.record(z.string(), row),
  critical: z.array(z.string()).default([]),
  gate: z.strictObject({
    ttl_seconds: z.number().int().min(1).max(600),
    profiles,
    action_profiles: z.record(z.string(), profiles).optional(),
    // Pending tickets allowed per user (APR-7): at most 5 at Level 2, 3 recommended.
    // The authenticator models trusted to approve critical actions: the public key (PEM) of
    // each model's attestation certificate (APR-8). Empty: none is trusted.
    attestation_trust_anchors: z
      .array(
        z.strictObject({
          name: z.string().min(1),
          public_key_pem: z.string().startsWith("-----BEGIN PUBLIC KEY-----"),
        }),
      )
      .optional(),
    // Wait before a newly added approver credential can approve, in seconds (APR-9).
    credential_cooling_off_seconds: z.number().int().min(0).optional(),
    // Failed approval attempts a ticket allows before it is rejected (CORE-19).
    max_failed_attempts: z.number().int().min(1).optional(),
    max_pending: z.number().int().min(1).max(5).optional(),
    // Pause on new tickets after the person declines, in seconds; 0 turns it off (APR-7).
    decline_cooldown_seconds: z.number().int().min(0).optional(),
  }),
});

export type PolicyData = z.infer<typeof PolicyFile>;

export interface Policy {
  data: PolicyData;
  decide(action: string, actor: ActorClassName): Decision;
  isCritical(action: string): boolean;
  // True when the action is listed (as read-only or with a row).
  isListed(action: string): boolean;
  // The approver profiles that may approve this action (APR-11).
  profilesFor(action: string): string[];
  // The pending-ticket cap and the decline cool-down in force, with the defaults applied.
  attestationAnchors(): { name: string; publicKeyPem: string }[];
  credentialCoolingOffSeconds(): number;
  maxPending(): number;
  maxFailedAttempts(): number;
  declineCooldownSeconds(): number;
}

// Used when the policy file doesn't set them: the kit's recommended values (APR-7). A
// deployment changes them with gate.max_pending and gate.decline_cooldown_seconds.
export const DEFAULT_MAX_PENDING = 3;
export const DEFAULT_DECLINE_COOLDOWN_SECONDS = 120;
export const DEFAULT_MAX_FAILED_ATTEMPTS = 5;
// 24 hours: the kit's recommendation for a newly added approver credential (APR-9).
export const DEFAULT_CREDENTIAL_COOLING_OFF_SECONDS = 86400;

// Reserved actions every policy lists as critical, never allowed (HGK-Policy 1.2, POL-1).
export const RESERVED_ACTIONS = [
  "approver_credential_add",
  "approver_credential_remove",
  "recovery_change",
] as const;

const STRICTNESS: Record<Decision, number> = { allow: 0, gate: 1, deny: 2 };

export function parsePolicy(text: string): Policy {
  const data = PolicyFile.parse(parse(text));
  for (const name of data.read_only) {
    if (data.actions[name]) throw new Error(`${name} is both read-only and listed under actions`);
  }
  for (const name of data.critical) {
    if (!data.actions[name]) throw new Error(`critical action ${name} has no policy row`);
  }
  // POL-1: start-up refuses a policy that lets any class off more lightly than `unknown`
  // (actor classes come from evidence an agent can forge), or that omits or allows a
  // reserved action.
  for (const [name, entry] of Object.entries(data.actions)) {
    for (const actor of ["human", "declared_agent", "suspected_agent"] as const) {
      if (STRICTNESS[entry[actor]] < STRICTNESS[entry.unknown]) {
        throw new Error(`${name}: ${actor} is looser than unknown (POL-1)`);
      }
    }
  }
  for (const name of RESERVED_ACTIONS) {
    const entry = data.actions[name];
    if (!entry) throw new Error(`reserved action ${name} is missing from actions (POL-1)`);
    if (!data.critical.includes(name))
      throw new Error(`reserved action ${name} is not critical (POL-1)`);
    if (ACTOR_CLASSES.some((actor) => entry[actor] === "allow")) {
      throw new Error(`reserved action ${name} may not be allowed to any actor class (POL-1)`);
    }
  }
  const readOnly = new Set(data.read_only);
  return {
    data,
    decide(action, actor) {
      const entry = data.actions[action];
      if (entry) return entry[actor];
      // Unlisted mutating actions are denied (control C4).
      return readOnly.has(action) ? "allow" : "deny";
    },
    isCritical: (action) => data.critical.includes(action),
    isListed: (action) => readOnly.has(action) || action in data.actions,
    profilesFor: (action) => data.gate.action_profiles?.[action] ?? data.gate.profiles,
    attestationAnchors: () =>
      (data.gate.attestation_trust_anchors ?? []).map((a) => ({
        name: a.name,
        publicKeyPem: a.public_key_pem,
      })),
    credentialCoolingOffSeconds: () =>
      data.gate.credential_cooling_off_seconds ?? DEFAULT_CREDENTIAL_COOLING_OFF_SECONDS,
    maxPending: () => data.gate.max_pending ?? DEFAULT_MAX_PENDING,
    maxFailedAttempts: () => data.gate.max_failed_attempts ?? DEFAULT_MAX_FAILED_ATTEMPTS,
    declineCooldownSeconds: () =>
      data.gate.decline_cooldown_seconds ?? DEFAULT_DECLINE_COOLDOWN_SECONDS,
  };
}

export const POLICY_PATH = path.join(process.cwd(), "policy", "hitl-policy.yaml");

let cached: Policy | undefined;

export function getPolicy(): Policy {
  cached ??= parsePolicy(readFileSync(POLICY_PATH, "utf8"));
  return cached;
}
