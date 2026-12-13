import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { issueEnrolmentCode } from "@/lib/auth/enrolment-codes";
import { users } from "@/lib/db/schema";
import { getDb } from "@/lib/db/server";
import { hookGate, hookNotFound } from "@/lib/hgk-test/gate";

const Body = z.strictObject({ username: z.string().trim().toLowerCase().max(200) });

// HGK test-mode hook: issues a one-time enrolment code for a test account (APR-5), as the
// console admin would. Not an audit event (kit contract, "Test-mode hooks").
export async function POST(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const db = getDb();
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, parsed.data.username))
    .limit(1);
  if (!user) return hookNotFound();

  const { code, expiresAt } = await issueEnrolmentCode(db, user.id);
  return NextResponse.json(
    { code, expires_at: expiresAt.toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
