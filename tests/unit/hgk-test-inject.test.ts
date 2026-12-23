// The inject hook's state: validated, kept until reset, and inert outside test mode.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertAuditWritable,
  decisionErrorInjected,
  injected,
  resetInjection,
  setInjection,
} from "@/lib/hgk-test/inject";

afterEach(() => {
  resetInjection();
  vi.unstubAllEnvs();
});

describe("setInjection", () => {
  it("keeps fields left out and replaces the ones sent", () => {
    expect(setInjection({ decision_error: true })).toEqual({
      decision_error: true,
      audit_failure: false,
      policy_engine: null,
    });
    expect(setInjection({ audit_failure: true, policy_engine: "deny" })).toEqual({
      decision_error: true,
      audit_failure: true,
      policy_engine: "deny",
    });
    expect(injected()).toMatchObject({ decision_error: true, audit_failure: true });
  });

  it("refuses unknown fields and wrong types, and changes nothing", () => {
    expect(setInjection({ nope: true })).toBeNull();
    expect(setInjection({ decision_error: "yes" })).toBeNull();
    expect(setInjection({ policy_engine: "maybe" })).toBeNull();
    expect(setInjection([])).toBeNull();
    expect(injected()).toEqual({
      decision_error: false,
      audit_failure: false,
      policy_engine: null,
    });
  });
});

describe("the switches act only in test mode, never in production", () => {
  it("do nothing with test mode off", () => {
    setInjection({ decision_error: true, audit_failure: true });
    expect(decisionErrorInjected()).toBe(false);
    expect(() => assertAuditWritable()).not.toThrow();
  });

  it("act in test mode", () => {
    vi.stubEnv("HGK_TEST_MODE", "1");
    setInjection({ decision_error: true, audit_failure: true });
    expect(decisionErrorInjected()).toBe(true);
    expect(() => assertAuditWritable()).toThrow(/audit write failed/);
  });

  it("do nothing in production even with test mode on", () => {
    vi.stubEnv("HGK_TEST_MODE", "1");
    vi.stubEnv("HGK_ENVIRONMENT", "production");
    setInjection({ decision_error: true, audit_failure: true });
    expect(decisionErrorInjected()).toBe(false);
    expect(() => assertAuditWritable()).not.toThrow();
  });
});
