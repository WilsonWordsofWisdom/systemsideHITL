// Writes request_log rows (control L1). Phase 2's guard logs every decision here;
// Phase 1 uses it for audited security events such as passkey enrolment (W7).
import { and, eq, inArray, isNull } from "drizzle-orm";
import { requestLog } from "./db/schema";
import { assertAuditWritable } from "./hgk-test/inject";
import type { AppDb } from "./db/types";

type Row = typeof requestLog.$inferInsert;

export async function logEvent(db: AppDb, row: Omit<Row, "id" | "ts"> & { ts?: Date }) {
  assertAuditWritable();
  await db.insert(requestLog).values(row);
}

// Writes the audit record (AUD-1) for something that happened to a ticket: created, superseded,
// approved, rejected, expired, consumed, declined, or a redemption attempt. Takes the ticket row
// so the record carries its user, requester, action and policy version.
export interface AuditTicket {
  id: string;
  userId: string;
  action: string;
  requestingSessionId: string | null;
  policyVersion: number | null;
}

export async function auditTicket(
  db: Pick<AppDb, "insert">,
  event: string,
  ticket: AuditTicket,
  result: { outcome?: "executed" | "blocked"; reason?: string | null; at?: Date } = {},
) {
  assertAuditWritable();
  await db.insert(requestLog).values({
    ...(result.at ? { ts: result.at } : {}),
    route: "api",
    method: "SYSTEM",
    pathOrTool: `ticket:${event}`,
    userId: ticket.userId,
    sessionId: ticket.requestingSessionId,
    actorSignals: { action: ticket.action },
    event,
    policyVersion: ticket.policyVersion,
    ticketId: ticket.id,
    outcome: result.outcome ?? "executed",
    reason: result.reason ?? null,
  });
}

// A redemption attempt that failed before the ticket was redeemed. The ticket may not exist; its ID
// is then recorded only if it has the ticket-ID shape (never an arbitrary caller string).
export async function auditRedemption(
  db: Pick<AppDb, "insert">,
  ticket: AuditTicket | undefined,
  ticketId: string,
  userId: string,
  sessionId: string,
  reason: string,
) {
  if (ticket) return auditTicket(db, "redemption", ticket, { outcome: "blocked", reason });
  assertAuditWritable();
  await db.insert(requestLog).values({
    route: "api",
    method: "SYSTEM",
    pathOrTool: "ticket:redemption",
    userId,
    sessionId,
    event: "redemption",
    ticketId: /^hitl_[A-Za-z0-9_-]{43}$/.test(ticketId) ? ticketId : null,
    outcome: "blocked",
    reason,
  });
}

// How the action a consumed ticket allowed ended: the guard's finish() logs it
// against the ticket. null means it is still running (or never reported).
export async function ticketActionOutcome(db: AppDb, ticketId: string) {
  const [row] = await db
    .select({ outcome: requestLog.outcome })
    .from(requestLog)
    .where(
      and(
        eq(requestLog.ticketId, ticketId),
        isNull(requestLog.event),
        inArray(requestLog.outcome, ["executed", "error"]),
      ),
    )
    .limit(1);
  return (row?.outcome as "executed" | "error" | undefined) ?? null;
}
