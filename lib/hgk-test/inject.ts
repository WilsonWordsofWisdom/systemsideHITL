// Test-mode "inject" hook state (kit contract: /hgk-test/inject): failures the suite turns on to
// check that the gate fails closed. Held on globalThis, so every route bundle sees the same
// switches. Each reader also checks test mode, so a switch left set can have no effect outside
// it (the hook itself answers 404 there).
import { isProduction, testModeOn } from "./mode";

export interface Injection {
  decision_error: boolean;
  audit_failure: boolean;
  policy_engine: "allow" | "gate" | "deny" | "error" | "timeout" | null;
}

const OFF: Injection = { decision_error: false, audit_failure: false, policy_engine: null };

const holder = globalThis as unknown as { __hgkInject?: Injection };
const state = () => (holder.__hgkInject ??= { ...OFF });

const active = () => testModeOn() && !isProduction();

export const injected = (): Injection => ({ ...state() });
export const resetInjection = () => {
  holder.__hgkInject = { ...OFF };
};

const ENGINE = ["allow", "gate", "deny", "error", "timeout"];

// Applies a request body: fields left out keep their value. Returns null for an invalid body.
export function setInjection(body: unknown): Injection | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const next = { ...state() };
  for (const [key, value] of Object.entries(body)) {
    if (key === "decision_error" || key === "audit_failure") {
      if (typeof value !== "boolean") return null;
      next[key] = value;
    } else if (key === "policy_engine") {
      if (value !== null && !ENGINE.includes(value as string)) return null;
      next.policy_engine = value as Injection["policy_engine"];
    } else {
      return null;
    }
  }
  holder.__hgkInject = next;
  return { ...next };
}

export const decisionErrorInjected = () => active() && state().decision_error;

export class AuditWriteFailed extends Error {
  constructor() {
    super("audit write failed (injected)");
  }
}

// Called before anything that must leave an audit record: no record, no ticket, no redemption (AUD-5).
export function assertAuditWritable() {
  if (active() && state().audit_failure) throw new AuditWriteFailed();
}
