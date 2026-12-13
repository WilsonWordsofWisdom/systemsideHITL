import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/server";
import { exportAudit } from "@/lib/hgk-test/audit";
import { hookGate } from "@/lib/hgk-test/gate";

export const dynamic = "force-dynamic";

// HGK test-mode hook: audit records as written, oldest first, optionally after a `seq`.
export async function GET(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  const afterRaw = new URL(request.url).searchParams.get("after");
  const after = afterRaw === null ? 0 : Number(afterRaw);
  if (!Number.isInteger(after) || after < 0) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const records = await exportAudit(getDb(), after);
  return NextResponse.json({ records }, { headers: { "Cache-Control": "no-store" } });
}
