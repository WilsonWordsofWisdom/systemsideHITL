import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { notices, users } from "@/lib/db/schema";
import { getDb } from "@/lib/db/server";
import { hookGate, hookNotFound } from "@/lib/hgk-test/gate";

export const dynamic = "force-dynamic";

// HGK test-mode hook: notices sent to a test account, oldest first (APR-9). The demo sends no
// email or text, so every notice is recorded in the database on the `in_app` channel.
export async function GET(request: Request) {
  const refused = hookGate(request);
  if (refused) return refused;
  const username = new URL(request.url).searchParams.get("username")?.trim().toLowerCase();
  if (!username) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const db = getDb();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, username));
  if (!user) return hookNotFound();
  const rows = await db
    .select()
    .from(notices)
    .where(eq(notices.userId, user.id))
    .orderBy(asc(notices.createdAt));
  return NextResponse.json(
    {
      notifications: rows.map((n) => ({
        ts: n.createdAt.toISOString(),
        channel: n.channel,
        kind: n.kind,
        text: n.text,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
