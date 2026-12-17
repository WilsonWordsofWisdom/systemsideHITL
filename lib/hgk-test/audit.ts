// Test-mode "audit export" hook: request_log rows as HGK audit records
// (schemas/audit-record.schema.json). Ticket changes, approval attempts and redemptions carry
// their own `event`; rows with a policy decision are "decision" events. There is no hash chain
// (the store is declared append-only) and no policy_loaded record yet. Rows that match no
// AUD-1 event are skipped.
import { asc } from "drizzle-orm";
import { requestLog } from "../db/schema";
import type { AppDb } from "../db/types";

type Row = typeof requestLog.$inferSelect;

export interface ExportedAuditRecord {
  seq: number;
  ts: string;
  event: string;
  route: string;
  user_id: string | null;
  requester: string | null;
  actor_class?: NonNullable<Row["actorClass"]>;
  evidence: Record<string, unknown>;
  decision: Row["policyDecision"];
  policy_version: number | null;
  ticket_id: string | null;
  outcome: "executed" | "blocked" | "error";
  reason: string | null;
}

function eventOf(row: Row): ExportedAuditRecord["event"] | null {
  if (row.event) return row.event;
  if (row.reason === "rate_limited") return "rate_limited";
  return row.policyDecision ? "decision" : null;
}

// `seq` is the row's position in the whole log (by time, then ID), so it stays stable
// whichever rows are skipped. Only rows after `after` are returned.
export async function exportAudit(db: AppDb, after = 0): Promise<ExportedAuditRecord[]> {
  const rows = await db.select().from(requestLog).orderBy(asc(requestLog.ts), asc(requestLog.id));
  const records: ExportedAuditRecord[] = [];
  rows.forEach((row, index) => {
    const seq = index + 1;
    const event = eventOf(row);
    if (seq <= after || !event) return;
    records.push({
      seq,
      ts: row.ts.toISOString(),
      event,
      route: row.pathOrTool,
      user_id: row.userId,
      requester: row.sessionId,
      // Ticket events have no actor class of their own; the field is left out, not null.
      ...(row.actorClass ? { actor_class: row.actorClass } : {}),
      evidence: row.actorSignals,
      decision: row.policyDecision,
      policy_version: row.policyVersion,
      ticket_id: row.ticketId,
      // The schema's outcomes have no "gated": a gated request was blocked until approved.
      outcome: row.outcome === "gated" ? "blocked" : row.outcome,
      reason: row.reason,
    });
  });
  return records;
}
