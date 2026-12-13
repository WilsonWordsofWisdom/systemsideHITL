import { NextResponse } from "next/server";
import { hookGate } from "@/lib/hgk-test/gate";
import { getPolicy } from "@/lib/hitl/policy";

export const dynamic = "force-dynamic";

// HGK test-mode hook: the policy loaded at start-up, as JSON (POL-1). It is the prototype's
// own policy shape; the differences from the kit's policy schema are K4 step 3.2.
export async function GET(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  return NextResponse.json(getPolicy().data, { headers: { "Cache-Control": "no-store" } });
}
