import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { users } from "@/lib/db/schema";
import { getDb } from "@/lib/db/server";
import { hookGate, hookNotFound } from "@/lib/hgk-test/gate";
import { resetTestAccount } from "@/lib/hgk-test/reset";

const Body = z.strictObject({
  username: z.string().trim().toLowerCase().max(200),
  scope: z.enum(["all", "tickets"]).default("all"),
});

// HGK test-mode hook: returns a test account and its test data to their starting state.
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

  await resetTestAccount(db, user.id, parsed.data.scope);
  return new Response(null, { status: 204 });
}
