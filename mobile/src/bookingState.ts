import { BOOKING_STATUS } from './constants';
import { tr } from './i18n';
import type { Booking } from './types';

/** A booking still to come: not over, and either confirmed or an unpaid hold that has not run out. */
export const isUpcoming = (b: Booking, now: number): boolean =>
  Date.parse(b.endsAt) > now && (b.status === BOOKING_STATUS.CONFIRMED || b.status === BOOKING_STATUS.CHECKED_IN
    || (b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT && (!b.holdExpiresAt || Date.parse(b.holdExpiresAt) > now)));

/** "Today", "Tomorrow" or "In 3 days", for the next ride. */
export function untilText(startsAt: string, now: number): string {
  const ms = Date.parse(startsAt) - now;
  if (ms <= 0) return tr('Now');
  const hours = ms / 3_600_000;
  if (hours < 1) return `${tr('In')} ${Math.max(1, Math.round(ms / 60_000))} ${tr('min')}`;
  if (hours < 24) return `${tr('In')} ${Math.round(hours)} ${tr('h')}`;
  const days = Math.round(hours / 24);
  return days === 1 ? tr('Tomorrow') : `${tr('In')} ${days} ${tr('days')}`;
}
