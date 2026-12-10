// The rides in some places over a time, and cancelling them with the riders and coaches told. Used by arena closures and "Cancel rides".
import type { AuthUser } from '../auth/decorators.ts';
import { cancelOccurrence } from '../bookings/attendance.service.ts';
import { lockOccurrence } from '../bookings/core.ts';
import { epochMs } from '../common/sql.ts';
import type { Tx } from '../common/sql.ts';
import { CANCEL_CAUSE } from '../config/constants.ts';
import { queueForAccounts } from '../notifications/outbox.ts';
import { when } from '../notifications/templates.ts';

export interface RideInTheWay {
  id: string; title: string; slotId: string | null; coachId: string; coachName: string; arenaName: string; startsAt: number;
  riders: { name: string; paid: boolean; emailed: boolean }[];
}

/** The rides in these places in that time which have not started. */
export async function ridesInTheWay(c: Tx, arenaIds: string[], from: string, to: string): Promise<RideInTheWay[]> {
  return (await c.query(
    `SELECT o.id, o.title, o.slot_id AS "slotId", o.coach_id AS "coachId", co.full_name AS "coachName", a.name AS "arenaName", ${epochMs('lower(o.during)')} AS "startsAt",
            coalesce((SELECT json_agg(json_build_object('name', r.full_name,
                'paid', EXISTS (SELECT 1 FROM receipts rc WHERE rc.for_booking_id = b.id),
                'emailed', EXISTS (SELECT 1 FROM accounts x WHERE x.status = 'active' AND x.email IS NOT NULL AND x.id IN (
                    SELECT r.account_id UNION SELECT g.guardian_account_id FROM guardian_riders g WHERE g.rider_id = r.id))) ORDER BY lower(r.full_name))
              FROM bookings b JOIN riders r ON r.id = b.rider_id
             WHERE b.occurrence_id = o.id AND (b.status IN ('confirmed', 'checked_in') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))), '[]') AS riders
       FROM occurrences o JOIN accounts co ON co.id = o.coach_id JOIN arenas a ON a.id = o.arena_id
      WHERE o.arena_id = ANY ($1::uuid[]) AND o.status IN ('draft', 'published') AND lower(o.during) > now() AND o.during && tstzrange($2::timestamptz, $3::timestamptz)
      ORDER BY lower(o.during), a.name`,
    [arenaIds, from, to],
  )).rows.map((r) => ({ ...r, startsAt: Number(r.startsAt) })) as RideInTheWay[];
}

/** A ride somebody is waiting for: it has riders, or was scheduled by hand. (An emptied slot is not one.) */
export const matters = (r: RideInTheWay): boolean => r.riders.length > 0 || !r.slotId;

/** Cancels the rides and sends each coach one message listing theirs. Answers how many rides somebody was waiting for. */
export async function cancelRides(c: Tx, rides: RideInTheWay[], p: { branchId: string; reason: string; key: string }, user: AuthUser): Promise<number> {
  for (const r of rides) await cancelOccurrence(c, (await lockOccurrence(c, r.id))!, { reason: p.reason, cause: CANCEL_CAUSE.CLUB }, user);
  const told = rides.filter(matters);
  const clock = (await c.query(`SELECT time_zone AS "timeZone", currency FROM branches WHERE id = $1`, [p.branchId])).rows[0] as { timeZone: string; currency: string };
  for (const coachId of new Set(told.map((r) => r.coachId))) {
    const mine = told.filter((r) => r.coachId === coachId);
    const lines = mine.map((r) => `- ${when(new Date(r.startsAt).toISOString(), { locale: 'en', ...clock })}, ${r.arenaName}: ${r.title} (${r.riders.length} ${r.riders.length === 1 ? 'rider' : 'riders'})`);
    await queueForAccounts(c, [coachId], { event: 'coach.rides_cancelled', branchId: p.branchId, dedupeKey: p.key, data: { arena: [...new Set(mine.map((r) => r.arenaName))].join(', '), reason: p.reason, rides: lines.join('\n') } });
  }
  return told.length;
}
