// HITL Gate Kit test-mode hooks: when they exist (kit contract: schemas/openapi.yaml, tag
// "Test-mode hooks"). Test mode is switched on by the environment only, never by a request,
// and the service refuses to start with it on in production. No Node-only imports here, so
// instrumentation.ts can use it in any runtime.
type Env = Record<string, string | undefined>;

export const MIN_TEST_KEY_LENGTH = 16;

export const testModeOn = (env: Env = process.env) => env.HGK_TEST_MODE === "1";

// Production is Vercel's production environment, or anything that says so explicitly.
export const isProduction = (env: Env = process.env) =>
  env.VERCEL_ENV === "production" || env.HGK_ENVIRONMENT === "production";

// Throws when test mode is on and the service is marked as production, or when it has no
// usable key. Called at start-up (instrumentation.ts) and before every hook call.
export function assertTestModeSafe(env: Env = process.env) {
  if (!testModeOn(env)) return;
  if (isProduction(env)) {
    throw new Error("Refusing to start: HGK_TEST_MODE=1 while the environment is production");
  }
  if ((env.HGK_TEST_KEY ?? "").length < MIN_TEST_KEY_LENGTH) {
    throw new Error(
      `HGK_TEST_MODE=1 needs HGK_TEST_KEY of at least ${MIN_TEST_KEY_LENGTH} characters`,
    );
  }
}
