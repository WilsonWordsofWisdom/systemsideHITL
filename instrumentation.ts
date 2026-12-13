import { assertTestModeSafe } from "./lib/hgk-test/mode";

// Fails the start-up when the HITL Gate Kit test-mode hooks are on in production.
export function register() {
  assertTestModeSafe();
}
