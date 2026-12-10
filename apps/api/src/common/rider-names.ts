import type { AuthUser } from '../auth/decorators.ts';
import { ROLE } from '../config/constants.ts';

/**
 * Who is booked, by name, for the dashboard calendar. The owner and the manager see every name, a coach only those in their own
 * slots and rides; everyone else, customers included, is given nothing. The account's own role counts, not the one it acts as.
 */
export function nameReader(user: AuthUser): [all: boolean, coachId: string | null] {
  const own = user.title ?? user.role;
  return [own === ROLE.OWNER || own === ROLE.MANAGER, own === ROLE.COACH ? user.id : null];
}

/** The names holding a place in the bookings picked by `where` (over bookings `k` and their ride `x`), or NULL when they may not be seen. */
export const riderNamesSql = (where: string, all: string, coachId: string, coachColumn: string) => `CASE WHEN ${all}::boolean OR ${coachColumn} = ${coachId}::uuid THEN
  coalesce((SELECT json_agg(rd.full_name ORDER BY lower(rd.full_name)) FROM bookings k JOIN occurrences x ON x.id = k.occurrence_id JOIN riders rd ON rd.id = k.rider_id
    WHERE ${where} AND (k.status IN ('confirmed','checked_in','completed') OR (k.status = 'pending_office_payment' AND k.hold_expires_at > now()))), '[]') END`;
