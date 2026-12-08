// "Pay at each session" holds a place without money, so a family may only have so many of those at once.
import type { Reason } from '@saddlio/domain';
import { OWNS_RIDER } from '../common/audit.ts';
import type { Tx } from '../common/sql.ts';
import { BOOKING_STATUS } from '../config/constants.ts';

export const limitReason = (limit: number): Reason => ({
  code: 'PAY_AT_SESSION_LIMIT' as Reason['code'],
  message: limit
    ? `You can hold at most ${limit} unpaid date${limit === 1 ? '' : 's'}. Pay for some at the office, cancel one, or use a package.`
    : 'Paying at each session is not offered. Use a package, or ask the club.',
});

/** How many more unpaid dates this family may take. Counts every rider the account looks after. */
export async function unpaidRoom(c: Tx, accountId: string, limit: number): Promise<number> {
  const held = (
    await c.query(
      `SELECT count(*)::int AS n FROM bookings b JOIN riders r ON r.id = b.rider_id
        WHERE b.pay_at_session AND b.status = $2 AND b.hold_expires_at > now() AND ${OWNS_RIDER('r', '$1')}`,
      [accountId, BOOKING_STATUS.PENDING_OFFICE_PAYMENT],
    )
  ).rows[0].n as number;
  return Math.max(0, limit - held);
}
