// Approval hash (FR17, control T1): canonical JSON, per-action volatile fields, snapshot binding.
import { describe, expect, it } from "vitest";
import {
  CanonicalJsonError,
  VOLATILE_FIELDS,
  queryForHash,
  canonicalJson,
  payloadHash,
  stripVolatile,
} from "@/lib/hitl/hash";
import { getPolicy } from "@/lib/hitl/policy";

const base = {
  action: "submit_application",
  method: "POST",
  query: {} as Record<string, string[]>,
  resourceId: "00000000-0000-4000-8000-000000000101",
  body: { declaration: "on" },
  snapshot: { version: 3, details: { attendance: 80, date: "2026-12-12" } },
};

describe("canonicalJson", () => {
  it("sorts keys at every level and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,1]},"b":1}',
    );
    expect(canonicalJson({ a: { c: null, d: [2, 1] }, b: 1 })).toBe(
      canonicalJson({ b: 1, a: { d: [2, 1], c: null } }),
    );
  });

  it("drops undefined members", () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});

describe("payloadHash refuses what it can't canonicalise (HGK CORE-5)", () => {
  it("a non-finite number is refused, not hashed as null", () => {
    const body = JSON.parse('{"declaration":"on","amount":1e999}') as Record<string, unknown>;
    expect(() => payloadHash({ ...base, body })).toThrow(CanonicalJsonError);
    expect(() => payloadHash({ ...base, body: { declaration: "on", amount: null } })).not.toThrow();
  });

  it("a lone surrogate in the snapshot", () => {
    expect(() => payloadHash({ ...base, snapshot: { title: "\ud83d" } })).toThrow(
      CanonicalJsonError,
    );
  });
});

describe("payloadHash", () => {
  it("is deterministic and independent of key order", () => {
    const reordered = {
      ...base,
      snapshot: { details: { date: "2026-12-12", attendance: 80 }, version: 3 },
    };
    expect(payloadHash(base)).toBe(payloadHash(reordered));
    expect(payloadHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores the named volatile fields", () => {
    const withVolatile = {
      ...base,
      body: { declaration: "on", csrf: "x", hitl_ticket: "hitl_y", continue_url: "https://evil" },
    };
    expect(payloadHash(withVolatile)).toBe(payloadHash(base));
  });

  it("changes when the draft is edited after approval (T5)", () => {
    const edited = { ...base, snapshot: { ...base.snapshot, version: 4 } };
    const bigger = {
      ...base,
      snapshot: { version: 3, details: { attendance: 800, date: "2026-12-12" } },
    };
    expect(payloadHash(edited)).not.toBe(payloadHash(base));
    expect(payloadHash(bigger)).not.toBe(payloadHash(base));
  });

  it("changes with the body, action or resource", () => {
    expect(payloadHash({ ...base, body: { declaration: "agree" } })).not.toBe(payloadHash(base));
    expect(payloadHash({ ...base, action: "pay_fee" })).not.toBe(payloadHash(base));
    expect(payloadHash({ ...base, resourceId: "other" })).not.toBe(payloadHash(base));
  });

  it("has a named volatile list for every action the policy can gate", () => {
    const { actions } = getPolicy().data;
    const gateable = Object.entries(actions)
      .filter(([, row]) => Object.values(row).includes("gate"))
      .map(([name]) => name);
    for (const action of gateable) expect(VOLATILE_FIELDS[action], action).toBeDefined();
    expect(stripVolatile("pay_fee", { csrf: "a", keep: "b" })).toEqual({ keep: "b" });
  });
});

describe("payloadHash covers the method and the query (HGK CORE-5)", () => {
  it("differs by method", () => {
    expect(payloadHash({ ...base, method: "PUT" })).not.toBe(payloadHash(base));
    expect(payloadHash({ ...base, method: "post" })).toBe(payloadHash(base));
  });

  it("differs by query, and ignores query order and the volatile fields", () => {
    const q = (s: string) => queryForHash("submit_application", new URLSearchParams(s));
    expect(payloadHash({ ...base, query: q("a=1") })).not.toBe(payloadHash(base));
    expect(payloadHash({ ...base, query: q("a=1&a=2") })).not.toBe(
      payloadHash({ ...base, query: q("a=2&a=1") }),
    );
    expect(payloadHash({ ...base, query: q("b=2&a=1") })).toBe(
      payloadHash({ ...base, query: q("a=1&b=2") }),
    );
    expect(payloadHash({ ...base, query: q("hitl_ticket=hitl_x&csrf=y") })).toBe(payloadHash(base));
  });

  it("builds the query as sorted names to arrays of values", () => {
    expect(queryForHash("pay_fee", new URLSearchParams("b=2&a=1&a=3"))).toEqual({
      a: ["1", "3"],
      b: ["2"],
    });
  });
});
