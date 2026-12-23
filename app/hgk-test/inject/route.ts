import { NextResponse } from "next/server";
import { hookGate } from "@/lib/hgk-test/gate";
import { injected, resetInjection, setInjection } from "@/lib/hgk-test/inject";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

// HGK test-mode hook: failures to inject, to check that the gate fails closed (CORE-3, AUD-5).
export async function GET(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  return NextResponse.json(injected(), { headers });
}

export async function POST(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  const next = setInjection(await request.json().catch(() => null));
  if (!next) return NextResponse.json({ error: "invalid_request" }, { status: 400, headers });
  return NextResponse.json(next, { headers });
}

export async function DELETE(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  resetInjection();
  return new Response(null, { status: 204 });
}
