// JSON.parse that refuses what the approval hash can't cover (HGK CORE-5, spec section 6
// step 2): an object with duplicate member names (I-JSON, RFC 7493, which JSON.parse
// silently resolves to the last one), and a number outside the IEEE 754 double range
// (1e999 would parse to Infinity and later serialise as null). Hashing must happen over
// the values the action will use, so these are refused before the body is read at all.
import { CanonicalJsonError } from "./hash";

export function parseStrictJson(text: string): unknown {
  const value: unknown = JSON.parse(text); // syntax check by the engine
  checkMembers(text);
  return value;
}

// Walks the text with a small tokenizer: the engine has already proved it is valid JSON,
// so this only tracks object member names per nesting level and number tokens.
function checkMembers(text: string) {
  const stack: Array<Set<string> | null> = [];
  let expectKey = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const token = text.slice(i, j + 1);
      i = j + 1;
      const top = stack[stack.length - 1];
      if (expectKey && top) {
        const name = JSON.parse(token) as string;
        if (top.has(name)) throw new CanonicalJsonError("duplicate member name");
        top.add(name);
        expectKey = false;
      }
      continue;
    }
    if (c === "{") {
      stack.push(new Set());
      expectKey = true;
    } else if (c === "[") {
      stack.push(null);
      expectKey = false;
    } else if (c === "}" || c === "]") {
      stack.pop();
      expectKey = false;
    } else if (c === ",") {
      expectKey = stack[stack.length - 1] instanceof Set;
    } else if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i + 1;
      while (j < n && /[0-9eE+\-.]/.test(text[j]!)) j++;
      if (!Number.isFinite(Number(text.slice(i, j))))
        throw new CanonicalJsonError("number out of range");
      i = j;
      continue;
    }
    i++;
  }
}
