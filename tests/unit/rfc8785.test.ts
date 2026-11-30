// canonicalJson (control T1) against RFC 8785, the JSON Canonicalization Scheme,
// for HITL Gate Kit K2 step 6. Vectors and their source: tests/fixtures/rfc8785.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CanonicalJsonError, canonicalJson } from "@/lib/hitl/hash";

const dir = fileURLToPath(new URL("../fixtures/rfc8785/", import.meta.url));
const read = (file: string) => readFileSync(`${dir}${file}`, "utf8");

// The IEEE 754 double with this bit pattern, as RFC 8785 Appendix B lists them.
function fromHex(hex: string) {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt(`0x${hex}`));
  return view.getFloat64(0);
}

interface NumberSample {
  ieee754: string;
  expected: string | null;
  note: string;
}

describe("RFC 8785 reference test vectors", () => {
  for (const name of readdirSync(`${dir}input`).sort()) {
    it(name, () => {
      expect(canonicalJson(JSON.parse(read(`input/${name}`)))).toBe(read(`output/${name}`));
    });
  }
});

describe("RFC 8785 Appendix B numbers", () => {
  const { samples } = JSON.parse(read("numbers.json")) as { samples: NumberSample[] };

  for (const s of samples.filter((x) => x.expected !== null)) {
    it(`${s.ieee754} is ${s.expected}`, () => {
      expect(canonicalJson(fromHex(s.ieee754))).toBe(s.expected);
    });
  }

  for (const s of samples.filter((x) => x.expected === null)) {
    it(`${s.ieee754} (${s.note.replace(/\s*\(\d\)$/, "")}) is refused`, () => {
      expect(() => canonicalJson(fromHex(s.ieee754))).toThrow(CanonicalJsonError);
    });
  }
});

describe("RFC 8785 input that must be refused", () => {
  it("a lone surrogate in a string", () => {
    expect(() => canonicalJson("\ud800")).toThrow(CanonicalJsonError);
  });

  it("a lone surrogate in a member name", () => {
    expect(() => canonicalJson({ "\udc00": 1 })).toThrow(CanonicalJsonError);
  });
});
