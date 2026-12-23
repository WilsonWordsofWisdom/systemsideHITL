// HITL ticket service (spec section 8, controls T1-T6). Every state change is a
// single conditional UPDATE, so concurrent requests can't both win. Expiry is
// evaluated against `now` at read, approve and consume time, never by a cron.
import { randomInt } from "node:crypto";
import { and, count, desc, eq, gt, lte, sql } from "drizzle-orm";
import { randomToken } from "../auth/crypto";
import { hitlTickets } from "../db/schema";
import type { AppDb } from "../db/types";
import { assertAuditWritable } from "../hgk-test/inject";
import { auditTicket } from "../log";

export type Ticket = typeof hitlTickets.$inferSelect;
export type TicketState = Ticket["state"];

// "hitl_" + 32 random bytes (256 bits) from the CSPRNG (control T4).
export function newTicketId() {
  return `hitl_${randomToken(32)}`;
}

// A confirmation code (HGK APR-7): 4 characters from an alphabet without look-alikes, from the
// CSPRNG and unrelated to the ticket ID. Read out or matched by eye, not typed in.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
export function newConfirmationCode() {
  return Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

// A request that may not create a ticket now: the account has too many pending, or the person
// declined a moment ago (HGK APR-7). The caller answers rate_limited with this retry time.
export class TicketLimitError extends Error {
  constructor(
    readonly reason: "pending_cap" | "decline_cooldown",
    readonly retryAfterSeconds: number,
  ) {
    super(reason);
  }
}

export const TICKET_ID_PATTERN = /^hitl_[A-Za-z0-9_-]{43}$/;

export interface TicketRequest {
  userId: string;
  action: string;
  resourceId: string | null;
  payloadHash: string;
  preview: Record<string, unknown>;
  actor: Record<string, unknown>;
  sessionId: string | null;
  clientId?: string | null;
  ttlSeconds: number;
  policyVersion: number;
  allowedProfiles: string[];
  // Pending tickets allowed for the user, and the pause after a decline (HGK APR-7).
  maxPending: number;
  declineCooldownSeconds: number;
}

// Marks a pending ticket past its expiry as expired. Returns the fresh row.
async function settleExpiry(db: AppDb, ticket: Ticket, now: Date): Promise<Ticket> {
  if (ticket.state !== "pending" || ticket.expiresAt > now) return ticket;
  const [row] = await db
    .update(hitlTickets)
    .set({ state: "expired", decidedAt: now })
    .where(
      and(
        eq(hitlTickets.id, ticket.id),
        eq(hitlTickets.state, "pending"),
        lte(hitlTickets.expiresAt, now),
      ),
    )
    .returning();
  if (row)
    await auditTicket(db, "ticket_expired", row, {
      outcome: "blocked",
      reason: "expired",
      at: now,
    });
  return row ?? (await rawGet(db, ticket.id)) ?? ticket;
}

async function rawGet(db: AppDb, id: string) {
  const [row] = await db.select().from(hitlTickets).where(eq(hitlTickets.id, id)).limit(1);
  return row;
}

export async function getTicket(db: AppDb, id: string, now = new Date()) {
  if (!TICKET_ID_PATTERN.test(id)) return undefined;
  const row = await rawGet(db, id);
  return row ? settleExpiry(db, row, now) : undefined;
}

// Returns the requesting session's pending ticket for the same action and
// resource when the payload is identical; otherwise supersedes it with a new one
// (decision 2026-11-21, confirmed by the owner 2026-11-23).
export async function requestTicket(
  db: AppDb,
  req: TicketRequest,
  now = new Date(),
): Promise<{ ticket: Ticket; reused: boolean; superseded: string[] }> {
  // One transaction per user, so two requests at once can't both slip under the cap (APR-7).
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${req.userId}))`);
    const superseded: string[] = [];
    if (req.sessionId) {
      const pending = await tx
        .select()
        .from(hitlTickets)
        .where(
          and(
            eq(hitlTickets.userId, req.userId),
            eq(hitlTickets.requestingSessionId, req.sessionId),
            eq(hitlTickets.action, req.action),
            eq(hitlTickets.state, "pending"),
            gt(hitlTickets.expiresAt, now),
          ),
        );
      for (const t of pending) {
        if (t.resourceId !== req.resourceId) continue;
        if (t.payloadHash === req.payloadHash) return { ticket: t, reused: true, superseded };
        const [rejected] = await tx
          .update(hitlTickets)
          .set({ state: "rejected", rejectReason: "superseded", decidedAt: now })
          .where(and(eq(hitlTickets.id, t.id), eq(hitlTickets.state, "pending")))
          .returning();
        if (rejected) {
          superseded.push(rejected.id);
          await auditTicket(tx, "ticket_superseded", rejected, {
            outcome: "blocked",
            reason: "superseded",
            at: now,
          });
        }
      }
    }
    // Pause after a decline (APR-7). A superseded ticket is not a decline.
    if (req.declineCooldownSeconds > 0) {
      const [declined] = await tx
        .select({ decidedAt: hitlTickets.decidedAt })
        .from(hitlTickets)
        .where(
          and(
            eq(hitlTickets.userId, req.userId),
            eq(hitlTickets.state, "rejected"),
            eq(hitlTickets.rejectReason, "declined"),
          ),
        )
        .orderBy(desc(hitlTickets.decidedAt))
        .limit(1);
      if (declined?.decidedAt) {
        const wait =
          declined.decidedAt.getTime() + req.declineCooldownSeconds * 1000 - now.getTime();
        if (wait > 0) throw new TicketLimitError("decline_cooldown", Math.ceil(wait / 1000));
      }
    }
    const [{ n }] = await tx
      .select({ n: count() })
      .from(hitlTickets)
      .where(
        and(
          eq(hitlTickets.userId, req.userId),
          eq(hitlTickets.state, "pending"),
          gt(hitlTickets.expiresAt, now),
        ),
      );
    if (n >= req.maxPending) throw new TicketLimitError("pending_cap", 60);
    const [ticket] = await tx
      .insert(hitlTickets)
      .values({
        id: newTicketId(),
        userId: req.userId,
        action: req.action,
        resourceId: req.resourceId,
        payloadHash: req.payloadHash,
        payloadPreview: req.preview,
        requestedByActor: req.actor,
        requestingSessionId: req.sessionId,
        requestingClientId: req.clientId ?? null,
        confirmationCode: newConfirmationCode(),
        policyVersion: req.policyVersion,
        allowedProfiles: req.allowedProfiles,
        createdAt: now,
        expiresAt: new Date(now.getTime() + req.ttlSeconds * 1000),
      })
      .returning();
    await auditTicket(tx, "ticket_created", ticket!, {
      outcome: "blocked",
      reason: "gated",
      at: now,
    });
    return { ticket: ticket!, reused: false, superseded };
  });
}

// pending -> approved, only before expiry (control T5). Returns the new row or null.
export async function approveTicket(
  db: AppDb,
  id: string,
  approval: { method: "passkey" | "device" | "otp"; meta: Record<string, unknown> },
  now = new Date(),
) {
  const [row] = await db
    .update(hitlTickets)
    .set({
      state: "approved",
      approvalMethod: approval.method,
      approverMeta: approval.meta,
      decidedAt: now,
    })
    .where(
      and(eq(hitlTickets.id, id), eq(hitlTickets.state, "pending"), gt(hitlTickets.expiresAt, now)),
    )
    .returning();
  if (row) await auditTicket(db, "ticket_approved", row, { reason: approval.method, at: now });
  return row ?? null;
}

// pending -> rejected (human declines).
export async function rejectTicket(db: AppDb, id: string, reason: string, now = new Date()) {
  const [row] = await db
    .update(hitlTickets)
    .set({ state: "rejected", rejectReason: reason, decidedAt: now })
    .where(and(eq(hitlTickets.id, id), eq(hitlTickets.state, "pending")))
    .returning();
  if (row) {
    // A person's decline is its own event; any other rejection is a ticket_rejected with its reason.
    await auditTicket(db, reason === "declined" ? "decline" : "ticket_rejected", row, {
      outcome: "blocked",
      reason,
      at: now,
    });
  }
  return row ?? null;
}

// Counts a failed approval submission against the ticket; at `max` the ticket is rejected with
// reason too_many_attempts (CORE-19). Returns whether this attempt rejected it.
export async function recordFailedAttempt(db: AppDb, id: string, max: number, now = new Date()) {
  const [row] = await db
    .update(hitlTickets)
    .set({ failedAttempts: sql`${hitlTickets.failedAttempts} + 1` })
    .where(and(eq(hitlTickets.id, id), eq(hitlTickets.state, "pending")))
    .returning({ failedAttempts: hitlTickets.failedAttempts });
  if (!row || row.failedAttempts < max) return false;
  return (await rejectTicket(db, id, "too_many_attempts", now)) !== null;
}

export type RedeemFailure =
  | "not_found"
  | "wrong_session"
  | "not_approved"
  | "rejected"
  | "expired"
  | "consumed"
  | "payload_mismatch";

export interface Redemption {
  userId: string;
  action: string;
  resourceId: string | null;
  payloadHash: string;
  sessionId: string | null;
  clientId?: string | null;
}

// The checks that don't need the payload: who is redeeming and the ticket's state.
// The guard runs these before the action's preconditions, so a replayed ticket is
// reported as "consumed" rather than as the action's own error.
export function stateFailure(
  ticket: Ticket,
  r: Pick<Redemption, "userId" | "sessionId" | "clientId">,
  now: Date,
): RedeemFailure | null {
  // Another user's ticket, or another session's, is the same failure (FR19, J07).
  if (ticket.userId !== r.userId) return "wrong_session";
  const boundToSession = ticket.requestingSessionId !== null;
  if (boundToSession && ticket.requestingSessionId !== r.sessionId) return "wrong_session";
  if (!boundToSession && ticket.requestingClientId !== (r.clientId ?? null)) return "wrong_session";
  if (ticket.state === "consumed") return "consumed";
  if (ticket.state === "rejected") return "rejected";
  if (ticket.state === "expired" || ticket.expiresAt <= now) return "expired";
  if (ticket.state === "pending") return "not_approved";
  return null;
}

function failureFor(ticket: Ticket, r: Redemption, now: Date): RedeemFailure | null {
  const failure = stateFailure(ticket, r, now);
  if (failure) return failure;
  if (
    ticket.action !== r.action ||
    ticket.resourceId !== r.resourceId ||
    ticket.payloadHash !== r.payloadHash
  ) {
    return "payload_mismatch";
  }
  return null;
}

// approved -> consumed, exactly once (control T2). Every binding is re-checked in
// the same UPDATE, so a race between the check and the write can't let a second
// request through.
export async function redeemTicket(
  db: AppDb,
  id: string,
  r: Redemption,
  now = new Date(),
): Promise<{ ok: true; ticket: Ticket } | { ok: false; reason: RedeemFailure; ticket?: Ticket }> {
  // Nothing is consumed while its record can't be written (AUD-5).
  assertAuditWritable();
  const ticket = await getTicket(db, id, now);
  if (!ticket) return { ok: false, reason: "not_found" };
  const failure = failureFor(ticket, r, now);
  if (failure) {
    await auditTicket(db, "redemption", ticket, { outcome: "blocked", reason: failure, at: now });
    return { ok: false, reason: failure, ticket };
  }

  const [consumed] = await db
    .update(hitlTickets)
    .set({ state: "consumed", consumedAt: now })
    .where(
      and(
        eq(hitlTickets.id, id),
        eq(hitlTickets.state, "approved"),
        eq(hitlTickets.userId, r.userId),
        eq(hitlTickets.action, r.action),
        eq(hitlTickets.payloadHash, r.payloadHash),
        gt(hitlTickets.expiresAt, now),
      ),
    )
    .returning();
  if (consumed) {
    await auditTicket(db, "redemption", consumed, { reason: "redeemed", at: now });
    await auditTicket(db, "ticket_consumed", consumed, { at: now });
    return { ok: true, ticket: consumed };
  }
  const latest = (await rawGet(db, id)) ?? ticket;
  const reason = failureFor(latest, r, now) ?? "consumed";
  await auditTicket(db, "redemption", latest, { outcome: "blocked", reason, at: now });
  return { ok: false, reason, ticket: latest };
}
