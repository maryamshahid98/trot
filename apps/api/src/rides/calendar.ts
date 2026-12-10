import { loadPolicy } from '../common/policy.ts';
import type { Tx } from '../common/sql.ts';

/**
 * The places of the dashboard calendar (arenas first, then outdoor) and the times in them that nobody has booked. Nothing is made
 * ahead (see availability.ts), so the free times are worked out here from each place's opening days and hours. A time lasts as long
 * as the shortest ride held there. Horses are not looked at: they depend on who is riding.
 */

/** A booked slot, or a ride put on the calendar by hand, overlapping the time `t`, as SQL; `on` says whose (the place or a coach). */
const taken = (on: 'arena_id' | 'coach_id', value: string) => `(
  EXISTS (SELECT 1 FROM slots s JOIN occurrences o ON o.slot_id = s.id JOIN bookings b ON b.occurrence_id = o.id
           WHERE s.open AND s.${on} = ${value} AND s.during && t.during
             AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now())))
  OR EXISTS (SELECT 1 FROM occurrences o WHERE o.slot_id IS NULL AND o.status <> 'cancelled' AND o.${on} = ${value} AND o.during && t.during))`;

/** Each place of the branch with the length of its times. An outdoor place is listed only while a ride is held there and it has hours. */
const PLACES = `
  SELECT a.id, a.name, a.off_site, a.slot_weekdays, a.max_capacity, a.slot_minutes, coalesce(r.minutes, a.slot_minutes) AS minutes
    FROM arenas a
    LEFT JOIN LATERAL (SELECT min(rt.duration_minutes) AS minutes FROM ride_types rt
      WHERE rt.branch_id = a.branch_id AND rt.active AND rt.in_arena = NOT a.off_site
        AND (CASE WHEN a.off_site THEN lower(btrim(rt.location)) = lower(a.name)
                  ELSE NOT EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = rt.id)
                    OR EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = rt.id AND x.arena_id = a.id) END)) r ON true
   WHERE a.branch_id = $1 AND a.active AND a.removed_at IS NULL
     AND (NOT a.off_site OR (r.minutes IS NOT NULL AND EXISTS (SELECT 1 FROM arena_hours h WHERE h.arena_id = a.id)))`;

export interface CalendarPlace { id: string; name: string; outdoor: boolean; hours: { from: string; to: string }[] }
export interface CalendarTime { arenaId: string; arenaName: string; startsAt: Date; endsAt: Date; blocked: string | null }

/** `from` and `to` are branch dates. With `free` false only the places are answered. */
export async function calendarOf(c: Tx, branchId: string, from: string, to: string, free: boolean): Promise<{ places: CalendarPlace[]; times: CalendarTime[] }> {
  const places = (await c.query(
    `SELECT p.id, p.name, p.off_site AS outdoor,
            coalesce((SELECT json_agg(json_build_object('from', to_char(h.opens_at, 'HH24:MI'), 'to', to_char(h.closes_at, 'HH24:MI')) ORDER BY h.opens_at) FROM arena_hours h WHERE h.arena_id = p.id), '[]') AS hours
       FROM (${PLACES}) p ORDER BY p.off_site, p.name`, [branchId],
  )).rows as CalendarPlace[];
  if (!free) return { places, times: [] };

  const { bookUntil } = await loadPolicy(c, branchId);
  const times = (await c.query(
    `SELECT p.id AS "arenaId", p.name AS "arenaName", lower(t.during) AS "startsAt", upper(t.during) AS "endsAt",
            CASE
              WHEN EXISTS (SELECT 1 FROM arena_closures k WHERE k.arena_id = p.id AND k.during && t.during) THEN 'The arena is closed at this time.'
              WHEN NOT EXISTS (SELECT 1 FROM arena_coaches x JOIN accounts co ON co.id = x.coach_id AND co.status = 'active'
                                WHERE x.arena_id = p.id AND NOT ${taken('coach_id', 'x.coach_id')}
                                  AND NOT EXISTS (SELECT 1 FROM staff_unavailability u WHERE u.staff_account_id = x.coach_id AND u.status = 'approved' AND u.during && t.during))
                THEN 'No coach is free at this time.'
            END AS blocked
       FROM (${PLACES}) p
       JOIN branches br ON br.id = $1
       JOIN arena_hours h ON h.arena_id = p.id
      CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d
      CROSS JOIN LATERAL generate_series(0, (extract(epoch FROM h.closes_at - h.opens_at) / 60)::int / p.minutes - 1) AS k
      CROSS JOIN LATERAL (SELECT (d::date + h.opens_at + make_interval(mins => k * p.minutes)) AT TIME ZONE br.time_zone AS start) x
      CROSS JOIN LATERAL (SELECT tstzrange(x.start, x.start + make_interval(mins => p.minutes)) AS during) t
      WHERE extract(dow FROM d)::int = ANY (p.slot_weekdays) AND x.start > now() AND ($4::date IS NULL OR d::date <= $4::date)
        AND NOT ${taken('arena_id', 'p.id')}
      ORDER BY x.start, p.name LIMIT 5000`, [branchId, from, to, bookUntil],
  )).rows as CalendarTime[];
  return { places, times };
}

/** A booking that holds a place, as SQL over the bookings row `b`. */
const HOLDS = `(b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))`;

/**
 * How full the days from `from` to `to` are, counting every open time, booked or not. Each place offers its capacity once per slot
 * length (an hour unless the arena says otherwise) of its opening hours, however short its rides are; closures are left out. A ride
 * outside those hours adds its own places.
 */
export async function placesFilled(c: Tx, branchId: string, from: string, to: string): Promise<{ places: number; filled: number }> {
  return (await c.query(
    `WITH period AS (SELECT time_zone AS tz, $2::date::timestamp AT TIME ZONE time_zone AS start, ($3::date + 1)::timestamp AT TIME ZONE time_zone AS stop FROM branches WHERE id = $1),
     open AS (
       SELECT p.id, p.max_capacity AS capacity, t.during
         FROM (${PLACES}) p
         CROSS JOIN period
         JOIN arena_hours h ON h.arena_id = p.id
        CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d
        CROSS JOIN LATERAL generate_series(0, (extract(epoch FROM h.closes_at - h.opens_at) / 60)::int / p.slot_minutes - 1) AS k
        CROSS JOIN LATERAL (SELECT (d::date + h.opens_at + make_interval(mins => k * p.slot_minutes)) AT TIME ZONE period.tz AS start) x
        CROSS JOIN LATERAL (SELECT tstzrange(x.start, x.start + make_interval(mins => p.slot_minutes)) AS during) t
        WHERE extract(dow FROM d)::int = ANY (p.slot_weekdays)
          AND NOT EXISTS (SELECT 1 FROM arena_closures z WHERE z.arena_id = p.id AND z.during && t.during)),
     rides AS (
       SELECT o.id, o.slot_id, o.arena_id, o.during, o.capacity, (SELECT count(*)::int FROM bookings b WHERE b.occurrence_id = o.id AND ${HOLDS}) AS riders
         FROM occurrences o, period
        WHERE o.branch_id = $1 AND o.status NOT IN ('cancelled', 'draft') AND lower(o.during) >= period.start AND lower(o.during) < period.stop),
     extra AS (
       SELECT coalesce(max(s.capacity), max(r.capacity)) AS capacity
         FROM rides r LEFT JOIN slots s ON s.id = r.slot_id
        WHERE (r.slot_id IS NULL OR r.riders > 0) AND NOT EXISTS (SELECT 1 FROM open t WHERE t.id = r.arena_id AND t.during && r.during)
        GROUP BY coalesce(r.slot_id, r.id))
     SELECT (coalesce((SELECT sum(capacity) FROM open), 0) + coalesce((SELECT sum(capacity) FROM extra), 0))::int AS places,
            coalesce((SELECT sum(riders) FROM rides), 0)::int AS filled`,
    [branchId, from, to],
  )).rows[0] as { places: number; filled: number };
}
