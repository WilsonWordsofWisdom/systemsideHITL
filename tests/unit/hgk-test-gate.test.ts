// HGK test-mode hooks stay off unless test mode is on, never run in production, and answer
// a missing or wrong key with the same bare 404.
import { describe, expect, it } from "vitest";
import { hookGate } from "@/lib/hgk-test/gate";
import { assertTestModeSafe } from "@/lib/hgk-test/mode";

const KEY = "k".repeat(24);
const on = { HGK_TEST_MODE: "1", HGK_TEST_KEY: KEY };
const call = (key?: string) =>
  new Request("http://localhost/hgk-test/policy", {
    headers: key === undefined ? {} : { "HGK-Test-Key": key },
  });

describe("assertTestModeSafe", () => {
  it("passes with test mode off, whatever else is set", () => {
    expect(() => assertTestModeSafe({ VERCEL_ENV: "production" })).not.toThrow();
  });
  it("refuses test mode in production, by Vercel's flag or HGK_ENVIRONMENT", () => {
    expect(() => assertTestModeSafe({ ...on, VERCEL_ENV: "production" })).toThrow(/production/);
    expect(() => assertTestModeSafe({ ...on, HGK_ENVIRONMENT: "production" })).toThrow(
      /production/,
    );
  });
  it("needs a test key of at least 16 characters", () => {
    expect(() => assertTestModeSafe({ HGK_TEST_MODE: "1" })).toThrow(/HGK_TEST_KEY/);
    expect(() => assertTestModeSafe({ HGK_TEST_MODE: "1", HGK_TEST_KEY: "short" })).toThrow();
    expect(() => assertTestModeSafe(on)).not.toThrow();
  });
});

describe("hookGate", () => {
  it("lets a call with the right key through", () => {
    expect(hookGate(call(KEY), on)).toBeNull();
  });
  it("gives the same empty 404 for every refusal", async () => {
    const refusals = [
      hookGate(call(KEY), {}), // test mode off
      hookGate(call(KEY), { ...on, VERCEL_ENV: "production" }),
      hookGate(call(KEY), { HGK_TEST_MODE: "1" }), // no key configured
      hookGate(call(), on), // no key sent
      hookGate(call("wrong"), on),
      hookGate(call(KEY.toUpperCase()), on),
    ];
    for (const r of refusals) {
      expect(r?.status).toBe(404);
      expect(await r?.text()).toBe("");
    }
  });
  it("does not treat HGK_TEST_MODE other than 1 as on", () => {
    expect(hookGate(call(KEY), { ...on, HGK_TEST_MODE: "true" })?.status).toBe(404);
  });
});
