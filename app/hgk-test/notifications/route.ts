import { NextResponse } from "next/server";
import { hookGate } from "@/lib/hgk-test/gate";

export const dynamic = "force-dynamic";

// HGK test-mode hook: notices sent to a test account (APR-9). The prototype sends none yet
// (passkey-change notices come in K4 step 3.4), so the list is always empty.
export async function GET(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  if (!new URL(request.url).searchParams.get("username")) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  return NextResponse.json({ notifications: [] }, { headers: { "Cache-Control": "no-store" } });
}
