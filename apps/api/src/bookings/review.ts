// "In review": a family books before the club has checked the rider's papers. The place is held while staff look.
import { MS } from '@saddlio/domain';
import type { Reason } from '@saddlio/domain';
import type { Tx } from '../common/sql.ts';
import { queueForAccounts } from '../notifications/outbox.ts';
import { DOC_KIND, DOC_STATUS, RIDER_STATUS, ROLE } from '../config/constants.ts';

/** How long a place waits for a decision. It is never held past the start of the session. */
export const REVIEW_HOURS = 24;
export const reviewDeadline = (now: number, startsAt: number) => Math.min(now + REVIEW_HOURS * MS.hour, startsAt);

/** Which document would settle each reason. */
const DOCUMENT_FOR: Record<string, string> = { MEDICAL_MISSING: DOC_KIND.MEDICAL_FORM, MEDICAL_EXPIRED: DOC_KIND.MEDICAL_FORM, WAIVER_MISSING: DOC_KIND.WAIVER };

/**
 * True when the only things stopping the booking are waiting for staff: a new rider not yet approved, or papers that
 * have been sent and not yet checked. Every other rule (age, level, weight, restrictions, clashes) still blocks.
 * Both the medical form (with its file) and the waiver must have been sent or already accepted, so an empty sign-up
 * cannot hold a place.
 */
export async function canWaitForReview(c: Tx, riderId: string, reasons: Reason[]): Promise<boolean> {
  if (!reasons.length || !reasons.every((r) => r.code === 'RIDER_NOT_ACTIVE' || r.code in DOCUMENT_FOR)) return false;
  const rider = (await c.query(`SELECT status::text AS status FROM riders WHERE id = $1`, [riderId])).rows[0];
  // A suspended or restricted rider is a decision already made, not one waiting.
  if (reasons.some((r) => r.code === 'RIDER_NOT_ACTIVE') && rider?.status !== RIDER_STATUS.PENDING_REVIEW) return false;
  const docs = (
    await c.query(
      `SELECT kind::text AS kind, status::text AS status FROM rider_documents
        WHERE rider_id = $1 AND (status = $3 OR (status = $2 AND (kind <> $4 OR file_key IS NOT NULL)))`,
      [riderId, DOC_STATUS.SUBMITTED, DOC_STATUS.VERIFIED, DOC_KIND.MEDICAL_FORM],
    )
  ).rows as { kind: string; status: string }[];
  const sent = (kind: string) => docs.some((d) => d.kind === kind);
  // A document that is the reason for blocking must have a newer copy waiting to be checked.
  const waiting = (kind: string) => docs.some((d) => d.kind === kind && d.status === DOC_STATUS.SUBMITTED);
  return sent(DOC_KIND.MEDICAL_FORM) && sent(DOC_KIND.WAIVER) && reasons.every((r) => !(r.code in DOCUMENT_FOR) || waiting(DOCUMENT_FOR[r.code]!));
}

/** Tells the people who can decide. */
export async function tellReviewers(c: Tx, p: { branchId: string; occurrenceId: string; bookingId: string; riderId: string; until: string }) {
  const staff = (
    await c.query(`SELECT a.id FROM accounts a JOIN account_branches b ON b.account_id = a.id WHERE b.branch_id = $1 AND a.status = 'active' AND a.role = ANY($2::text[]::account_role[])`, [p.branchId, [ROLE.RECEPTION, ROLE.MANAGER]])
  ).rows.map((r) => r.id as string);
  const name = (await c.query(`SELECT full_name AS n FROM riders WHERE id = $1`, [p.riderId])).rows[0]?.n as string;
  await queueForAccounts(c, staff, { event: 'review.requested', branchId: p.branchId, occurrenceId: p.occurrenceId, dedupeKey: `booking:${p.bookingId}:review`, data: { riderName: name, decideBy: p.until } });
}
