// The rides a rider has ahead of them, and cancelling them when their level changes.
import type { AuthUser } from '../auth/decorators.ts';
import { lockOccurrence, promoteWaitlist, returnPackageClass, toOccurrence } from '../bookings/core.ts';
import { writeAudit } from '../common/audit.ts';
import { loadPolicy } from '../common/policy.ts';
import { epochMs } from '../common/sql.ts';
import type { Tx } from '../common/sql.ts';
import { AUDIT, BOOKING_STATUS, CANCEL_CAUSE, ENTITY, PAY_WITH } from '../config/constants.ts';
import { queueForAccounts, queueForRider } from '../notifications/outbox.ts';
import { when } from '../notifications/templates.ts';

export interface RideAhead { bookingId: string; occurrenceId: string; title: string; coachId: string; startsAt: number; status: string; payWith: string; packageId: string | null; paid: boolean }

/** The rider's bookings for rides that have not started. */
export async function ridesAhead(c: Tx, riderId: string): Promise<RideAhead[]> {
  return (await c.query(
    `SELECT b.id AS "bookingId", o.id AS "occurrenceId", o.title, o.coach_id AS "coachId", ${epochMs('lower(o.during)')} AS "startsAt", b.status, b.pay_with AS "payWith", b.rider_package_id AS "packageId",
            EXISTS (SELECT 1 FROM receipts x WHERE x.for_booking_id = b.id) AS paid
       FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
      WHERE b.rider_id = $1 AND lower(o.during) > now() AND o.status <> 'cancelled'
        AND (b.status IN ('confirmed','checked_in') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))
      ORDER BY lower(o.during)`,
    [riderId],
  )).rows.map((r) => ({ ...r, startsAt: Number(r.startsAt) })) as RideAhead[];
}

/** One message to each coach, listing their rides the rider has been taken off. */
async function tellCoaches(c: Tx, rider: { id: string; branchId: string; level: string }, rides: RideAhead[]): Promise<void> {
  const name = (await c.query(`SELECT full_name AS name FROM riders WHERE id = $1`, [rider.id])).rows[0].name as string;
  const clock = (await c.query(`SELECT time_zone AS "timeZone", currency FROM branches WHERE id = $1`, [rider.branchId])).rows[0] as { timeZone: string; currency: string };
  for (const coachId of new Set(rides.map((r) => r.coachId))) {
    const mine = rides.filter((r) => r.coachId === coachId);
    const lines = mine.map((r) => `- ${when(new Date(r.startsAt).toISOString(), { locale: 'en', ...clock })}: ${r.title}`);
    await queueForAccounts(c, [coachId], { event: 'coach.rider_removed', branchId: rider.branchId, dedupeKey: `level:${mine[0]!.bookingId}`, data: { riderName: name, newLevel: rider.level, rides: lines.join('\n') } });
  }
}

/** Cancels them as the club's doing: nothing is charged, package rides go back, the horses are freed and the family is told. */
export async function cancelForLevelChange(c: Tx, rider: { id: string; branchId: string; level: string }, rides: RideAhead[], user: AuthUser): Promise<void> {
  if (!rides.length) return;
  const policy = await loadPolicy(c, rider.branchId);
  for (const b of rides) {
    const occ = (await lockOccurrence(c, b.occurrenceId))!;
    await c.query(`UPDATE bookings SET status = $2, in_review = false, cancelled_at = now(), cancel_cause = $3, consumed_class = false WHERE id = $1`, [b.bookingId, BOOKING_STATUS.CANCELLED, CANCEL_CAUSE.CLUB]);
    // An unpaid office booking never spent a ride, so there is nothing to give back.
    if (b.payWith === PAY_WITH.PACKAGE && b.packageId && b.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT) await returnPackageClass(c, b.packageId, b.bookingId, user.id);
    await c.query(`DELETE FROM horse_assignments a USING occurrences o WHERE o.id = a.occurrence_id AND o.id = $1 AND (a.rider_id = $2 OR (o.slot_id IS NOT NULL AND a.rider_id IS NULL))`, [b.occurrenceId, rider.id]);
    await queueForRider(c, rider.id, { event: 'booking.cancelled', branchId: rider.branchId, occurrenceId: b.occurrenceId, dedupeKey: `booking:${b.bookingId}:cancelled`, data: { byClub: true, newLevel: rider.level, paid: b.paid } });
    await writeAudit(c, user, rider.branchId, AUDIT.BOOKING_CANCEL, ENTITY.BOOKING, b.bookingId, { cause: CANCEL_CAUSE.CLUB, levelChangedTo: rider.level });
    await promoteWaitlist(c, { ...toOccurrence(occ), branchId: occ.branchId }, Date.now(), policy, user);
  }
  await tellCoaches(c, rider, rides);
}
