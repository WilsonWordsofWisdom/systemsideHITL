// JSON bodies the approval hash can't cover are refused before they are read (HGK CORE-5).
import { describe, expect, it } from "vitest";
import { CanonicalJsonError } from "@/lib/hitl/hash";
import { parseStrictJson } from "@/lib/hitl/strict-json";

describe("parseStrictJson", () => {
  it("parses ordinary JSON like JSON.parse", () => {
    const text = '{"a":[1,{"b":"x,\\"y\\""}],"c":{"a":2},"d":-1.5e2,"e":null}';
    expect(parseStrictJson(text)).toEqual(JSON.parse(text));
  });

  it("allows the same member name at different levels and in different objects", () => {
    expect(() => parseStrictJson('{"a":{"a":1},"b":[{"a":1},{"a":2}]}')).not.toThrow();
  });

  it("refuses duplicate member names at any level", () => {
    expect(() => parseStrictJson('{"a":"1","a":"2"}')).toThrow(CanonicalJsonError);
    expect(() => parseStrictJson('{"x":{"a":1,"b":2,"a":3}}')).toThrow(CanonicalJsonError);
    expect(() => parseStrictJson('[{"a":1,"a":1}]')).toThrow(CanonicalJsonError);
  });

  it("is not fooled by member names inside string values", () => {
    expect(() => parseStrictJson('{"a":"\\"a\\":1","b":"a"}')).not.toThrow();
  });

  it("refuses numbers outside the double range", () => {
    expect(() => parseStrictJson('{"amount":1e999}')).toThrow(CanonicalJsonError);
    expect(() => parseStrictJson('{"x":[-1e999]}')).toThrow(CanonicalJsonError);
    expect(() => parseStrictJson('{"amount":1e308}')).not.toThrow();
  });

  it("still rejects invalid JSON", () => {
    expect(() => parseStrictJson('{"a":')).toThrow(SyntaxError);
  });
});
