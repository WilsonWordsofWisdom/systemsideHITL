// Approval hash (FR17, control T1): SHA-256 of canonical JSON covering the method, the
// action (the route), the resource, the query, the request body and a snapshot of the
// stored resource (HGK CORE-5, spec section 6).
import { sha256Hex } from "../auth/crypto";

// Input RFC 8785 (JCS) and I-JSON don't allow is refused rather than hashed
// (HGK CORE-5; decision 2026-11-29). NaN and Infinity would otherwise serialise
// as null, so {"amount": 1e999} would hash the same as {"amount": null}.
export class CanonicalJsonError extends Error {}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function checkString(text: string) {
  if (LONE_SURROGATE.test(text)) throw new CanonicalJsonError("lone surrogate");
}

// Canonical JSON (RFC 8785): object keys sorted at every level by UTF-16 code
// units, undefined members dropped; non-finite numbers and lone surrogates throw.
export function canonicalJson(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new CanonicalJsonError("non-finite number");
  }
  if (typeof value === "string") checkString(value);
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [k] of entries) checkString(k);
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// Fields that differ between the first request and the retry without changing
// what is being approved. Named per action so an omission is visible (risk 8).
const COMMON_VOLATILE = ["csrf", "hitl_ticket", "signals", "continue_url"];
export const VOLATILE_FIELDS: Record<string, readonly string[]> = {
  submit_application: COMMON_VOLATILE,
  pay_fee: COMMON_VOLATILE,
  recovery_change: COMMON_VOLATILE,
  approver_credential_add: COMMON_VOLATILE,
  approver_credential_remove: COMMON_VOLATILE,
  delete_application: COMMON_VOLATILE,
  delete_application_json: COMMON_VOLATILE,
};

export function stripVolatile(action: string, body: Record<string, unknown>) {
  const drop = new Set(VOLATILE_FIELDS[action] ?? COMMON_VOLATILE);
  return Object.fromEntries(Object.entries(body).filter(([k]) => !drop.has(k)));
}

// The query as an object of sorted names to arrays of values, without the volatile fields.
export function queryForHash(action: string, params: URLSearchParams) {
  const drop = new Set(VOLATILE_FIELDS[action] ?? COMMON_VOLATILE);
  const query: Record<string, string[]> = {};
  for (const name of [...new Set(params.keys())].filter((k) => !drop.has(k)).sort()) {
    query[name] = params.getAll(name);
  }
  return query;
}

export function payloadHash(input: {
  action: string;
  method: string;
  resourceId: string | null;
  query: Record<string, string[]>;
  body: Record<string, unknown>;
  snapshot: unknown;
}): string {
  return sha256Hex(
    canonicalJson({
      action: input.action,
      method: input.method.toUpperCase(),
      resourceId: input.resourceId,
      query: input.query,
      body: stripVolatile(input.action, input.body),
      snapshot: sha256Hex(canonicalJson(input.snapshot ?? null)),
    }),
  );
}
