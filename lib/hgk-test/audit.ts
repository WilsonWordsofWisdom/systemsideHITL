// Test-mode "audit export" hook: request_log rows as best-effort HGK audit records
// (schemas/audit-record.schema.json). The prototype has no HGK audit log yet: no ticket
// lifecycle events, no hash chain, no policy_loaded record. Those gaps are meant to show up
// on the suite's first run (K4 step 2) and are closed in step 3.6, so this maps only what
// request_log really records and skips rows that match no AUD-1 event.
import { asc } from "drizzle-orm";
import { requestLog } from "../db/schema";
import type { AppDb } from "../db/types";

type Row = typeof requestLog.$inferSelect;

export interface ExportedAuditRecord {
  seq: number;
  ts: string;
  event: "decision" | "rate_limited";
  route: string;
  user_id: string | null;
  requester: string | null;
  actor_class: Row["actorClass"];
  evidence: Record<string, unknown>;
  decision: Row["policyDecision"];
  ticket_id: string | null;
  outcome: "executed" | "blocked" | "error";
  reason: string | null;
}

function eventOf(row: Row): ExportedAuditRecord["event"] | null {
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
      actor_class: row.actorClass,
      evidence: row.actorSignals,
      decision: row.policyDecision,
      ticket_id: row.ticketId,
      // The schema's outcomes have no "gated": a gated request was blocked until approved.
      outcome: row.outcome === "gated" ? "blocked" : row.outcome,
      reason: row.reason,
    });
  });
  return records;
}
