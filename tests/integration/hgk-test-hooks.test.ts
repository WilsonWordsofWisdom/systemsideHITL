// HGK test-mode hooks' data side: reset and the audit export.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applications,
  hitlTickets,
  passkeyEnrolmentCodes,
  passkeys,
  rateLimits,
  requestLog,
  users,
} from "@/lib/db/schema";
import type { AppDb } from "@/lib/db/types";
import { exportAudit } from "@/lib/hgk-test/audit";
import { resetTestAccount } from "@/lib/hgk-test/reset";
import { issueEnrolmentCode } from "@/lib/auth/enrolment-codes";
import { DEMO_USER_ID, SECOND_USER_ID } from "@/scripts/seed";
import { eq } from "drizzle-orm";
import { createTestDb } from "../helpers/db";

let db: AppDb;
let close: () => Promise<void>;
const t0 = new Date("2026-12-01T09:00:00Z");

beforeAll(async () => {
  ({ db, close } = await createTestDb({ seed: true }));
});
afterAll(async () => close());

async function dirty() {
  await db.insert(passkeys).values([
    { userId: DEMO_USER_ID, credentialId: "cred-demo", publicKey: "pk" },
    { userId: SECOND_USER_ID, credentialId: "cred-second", publicKey: "pk" },
  ]);
  await db.insert(hitlTickets).values({
    id: "hitl_demo",
    userId: DEMO_USER_ID,
    action: "pay_fee",
    payloadHash: "h",
    payloadPreview: {},
    requestedByActor: {},
    expiresAt: new Date(t0.getTime() + 60_000),
  });
  await db.insert(rateLimits).values({ key: "ip:1", windowStart: t0, count: 9 });
  await issueEnrolmentCode(db, DEMO_USER_ID, t0);
  await db
    .update(applications)
    .set({ status: "draft" })
    .where(eq(applications.userId, DEMO_USER_ID));
  await db.update(users).set({ phone: "123" }).where(eq(users.id, DEMO_USER_ID));
}

describe("resetTestAccount", () => {
  beforeEach(async () => {
    await db.delete(hitlTickets);
    await db.delete(passkeys);
    await dirty();
  });

  it("scope all clears the account's passkeys, tickets, codes and counters, and restores data", async () => {
    await resetTestAccount(db, DEMO_USER_ID, "all");
    expect(await db.select().from(passkeys).where(eq(passkeys.userId, DEMO_USER_ID))).toEqual([]);
    expect(await db.select().from(hitlTickets)).toEqual([]);
    expect(await db.select().from(passkeyEnrolmentCodes)).toEqual([]);
    expect(await db.select().from(rateLimits)).toEqual([]);
    const apps = await db.select().from(applications).where(eq(applications.userId, DEMO_USER_ID));
    expect(apps.map((a) => a.status).sort()).toEqual(["draft", "paid", "submitted"]);
    const [user] = await db.select().from(users).where(eq(users.id, DEMO_USER_ID));
    expect(user.phone).toBeNull();
  });

  it("leaves another account's passkeys alone", async () => {
    await resetTestAccount(db, DEMO_USER_ID, "all");
    const rows = await db.select().from(passkeys);
    expect(rows.map((r) => r.userId)).toEqual([SECOND_USER_ID]);
  });

  it("scope tickets keeps the account's passkeys", async () => {
    await resetTestAccount(db, DEMO_USER_ID, "tickets");
    const rows = await db.select().from(passkeys).where(eq(passkeys.userId, DEMO_USER_ID));
    expect(rows).toHaveLength(1);
    expect(await db.select().from(hitlTickets)).toEqual([]);
  });

  it("keeps the audit log (AUD-4)", async () => {
    await db.insert(requestLog).values({
      route: "api",
      method: "POST",
      pathOrTool: "pay_fee",
      outcome: "gated",
      policyDecision: "gate",
    });
    await resetTestAccount(db, DEMO_USER_ID, "all");
    expect(await db.select().from(requestLog)).toHaveLength(1);
    await db.delete(requestLog);
  });
});

describe("exportAudit", () => {
  beforeEach(async () => {
    await db.delete(requestLog);
    await db.insert(requestLog).values([
      {
        ts: new Date(t0.getTime()),
        route: "api",
        method: "POST",
        pathOrTool: "pay_fee",
        userId: DEMO_USER_ID,
        actorClass: "declared_agent",
        policyDecision: "gate",
        outcome: "gated",
        ticketId: "hitl_x",
      },
      // Not an AUD-1 event: no policy decision.
      {
        ts: new Date(t0.getTime() + 1000),
        route: "web",
        method: "POST",
        pathOrTool: "console_enrolment_code",
        outcome: "executed",
        reason: "enrolment_code_issued",
      },
      {
        ts: new Date(t0.getTime() + 2000),
        route: "api",
        method: "POST",
        pathOrTool: "pay_fee",
        outcome: "blocked",
        reason: "rate_limited",
      },
    ]);
  });

  it("maps decisions and rate limits, oldest first, with a stable seq", async () => {
    const records = await exportAudit(db);
    expect(records.map((r) => [r.seq, r.event, r.outcome])).toEqual([
      [1, "decision", "blocked"],
      [3, "rate_limited", "blocked"],
    ]);
    expect(records[0]).toMatchObject({
      ts: t0.toISOString(),
      decision: "gate",
      actor_class: "declared_agent",
      ticket_id: "hitl_x",
      user_id: DEMO_USER_ID,
    });
  });

  it("returns only records after a seq", async () => {
    expect((await exportAudit(db, 1)).map((r) => r.seq)).toEqual([3]);
    expect(await exportAudit(db, 3)).toEqual([]);
  });
});
