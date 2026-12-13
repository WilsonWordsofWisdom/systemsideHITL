// The one check every test-mode hook starts with. Test mode off, production, no key set, or
// a missing or wrong HGK-Test-Key header all give the same bare 404, so the hooks can't be
// discovered. The key is compared in constant time (kit contract, "Test-mode hooks").
import { createHash, timingSafeEqual } from "node:crypto";
import { MIN_TEST_KEY_LENGTH, isProduction, testModeOn } from "./mode";

type Env = Record<string, string | undefined>;

const digest = (value: string) => createHash("sha256").update(value).digest();

export const hookNotFound = () => new Response(null, { status: 404 });

// Null when the call may go ahead; otherwise the 404 to return.
export function hookGate(request: Request, env: Env = process.env): Response | null {
  const key = env.HGK_TEST_KEY ?? "";
  if (!testModeOn(env) || isProduction(env) || key.length < MIN_TEST_KEY_LENGTH) {
    return hookNotFound();
  }
  const sent = request.headers.get("HGK-Test-Key") ?? "";
  return timingSafeEqual(digest(sent), digest(key)) ? null : hookNotFound();
}
