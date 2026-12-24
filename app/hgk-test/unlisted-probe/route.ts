import { isProduction, testModeOn } from "@/lib/hgk-test/mode";
import { hookNotFound } from "@/lib/hgk-test/gate";
import { journeyAction } from "@/lib/journey/handler";

export const dynamic = "force-dynamic";

// HGK test-mode probe for CORE-2: a state-changing route whose action the policy does not
// list, as a developer would add by mistake. The guard must deny it. It lives outside app/api
// on purpose (the coverage build test requires every route there to name a listed action), it
// is a bare 404 unless test mode is on and the environment isn't production, and it does
// nothing: the guard denies before `run`, and `run` would change no state even if it were reached.
export async function POST(request: Request) {
  if (!testModeOn() || isProduction()) return hookNotFound();
  return journeyAction(request, {
    action: "hgk_unlisted_probe",
    errorPath: "/",
    run: async () => ({ json: { ok: true } }),
  });
}
