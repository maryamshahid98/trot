import type { Tx } from '../bookings/core.ts';

/**
 * Slots made from an arena's timings. The days and times come from arena_hours, the length and open weekdays from the arena, and the
 * arena's coaches take turns. A time is left out when the arena is closed, the coach is away or busy, or something is already there.
 */

/** Every time the timings ask for, from day $2 to day $3 (branch dates), numbered in order. $1 is the arena. */
const WANTED = `
  SELECT row_number() OVER (ORDER BY x.start) AS n, x.start, x.start + make_interval(mins => x.minutes) AS finish
    FROM (SELECT (d::date + h.opens_at + make_interval(mins => k * a.slot_minutes)) AT TIME ZONE br.time_zone AS start, a.slot_minutes AS minutes
            FROM arenas a JOIN branches br ON br.id = a.branch_id JOIN arena_hours h ON h.arena_id = a.id
           CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d
           CROSS JOIN LATERAL generate_series(0, (extract(epoch FROM h.closes_at - h.opens_at) / 60)::int / a.slot_minutes - 1) AS k
           WHERE a.id = $1 AND extract(dow FROM d)::int = ANY (a.slot_weekdays)) x
   WHERE x.start > now()`;

/** Today and the last day of the horizon, as the branch counts days. */
export async function horizon(c: Tx, arenaId: string, months: number): Promise<{ today: string; last: string }> {
  return (await c.query(
    `SELECT (now() AT TIME ZONE br.time_zone)::date::text AS today, ((now() AT TIME ZONE br.time_zone)::date + make_interval(months => $2) - interval '1 day')::date::text AS last
       FROM arenas a JOIN branches br ON br.id = a.branch_id WHERE a.id = $1`,
    [arenaId, months],
  )).rows[0] as { today: string; last: string };
}

const coachesOf = async (c: Tx, arenaId: string): Promise<string[]> =>
  (await c.query(`SELECT coach_id FROM arena_coaches WHERE arena_id = $1 ORDER BY coach_id`, [arenaId])).rows.map((r) => r.coach_id as string);

/** Makes the missing slots from `from` to `to`. Returns how many were made. */
export async function fill(c: Tx, arenaId: string, from: string, to: string): Promise<number> {
  if (from > to) return 0;
  const coaches = await coachesOf(c, arenaId);
  let made = 0;
  // One pass per coach: a time whose turn falls on a busy coach is offered to the next one.
  for (let turn = 0; turn < coaches.length; turn++) {
    const r = await c.query(
      `WITH wanted AS (${WANTED}),
            offered AS (SELECT w.start, w.finish, ($4::uuid[])[((w.n + $5) % cardinality($4::uuid[])) + 1] AS coach FROM wanted w)
       INSERT INTO slots (branch_id, arena_id, coach_id, during, capacity)
       SELECT a.branch_id, a.id, o.coach, tstzrange(o.start, o.finish), a.max_capacity
         FROM offered o JOIN arenas a ON a.id = $1
        WHERE NOT EXISTS (SELECT 1 FROM slots s WHERE s.arena_id = a.id AND s.during && tstzrange(o.start, o.finish) AND (s.open OR s.closed_by_hand))
          AND NOT EXISTS (SELECT 1 FROM arena_closures k WHERE k.arena_id = a.id AND k.during && tstzrange(o.start, o.finish))
          AND NOT EXISTS (SELECT 1 FROM staff_unavailability u WHERE u.staff_account_id = o.coach AND u.status = 'approved' AND u.during && tstzrange(o.start, o.finish))
          AND NOT EXISTS (SELECT 1 FROM occurrences x WHERE x.slot_id IS NULL AND x.status <> 'cancelled' AND x.during && tstzrange(o.start, o.finish) AND (x.arena_id = a.id OR x.coach_id = o.coach))
       ON CONFLICT DO NOTHING`,
      [arenaId, from, to, coaches, turn],
    );
    made += r.rowCount ?? 0;
  }
  return made;
}

/** How many of the wanted times have no open slot. */
export async function missing(c: Tx, arenaId: string, from: string, to: string): Promise<number> {
  if (from > to) return 0;
  return (await c.query(
    `WITH wanted AS (${WANTED}) SELECT count(*)::int AS n FROM wanted w WHERE NOT EXISTS (SELECT 1 FROM slots s WHERE s.arena_id = $1 AND s.open AND s.during = tstzrange(w.start, w.finish))`,
    [arenaId, from, to],
  )).rows[0].n as number;
}

/** Open slots from day `from` to `to` that the timings no longer ask for, with who is booked into each. Extra slots, added by hand, are not counted. */
export async function outside(c: Tx, arenaId: string, from: string, to: string): Promise<{ id: string; startsAt: Date; riders: string[] }[]> {
  return (await c.query(
    `WITH wanted AS (${WANTED})
     SELECT s.id, lower(s.during) AS "startsAt",
            ARRAY(SELECT r.full_name FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id JOIN riders r ON r.id = b.rider_id
                   WHERE o.slot_id = s.id AND (b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now())) ORDER BY r.full_name) AS riders
       FROM slots s JOIN arenas a ON a.id = s.arena_id JOIN branches br ON br.id = a.branch_id
      WHERE s.arena_id = $1 AND s.open AND NOT s.extra AND lower(s.during) > now() AND (lower(s.during) AT TIME ZONE br.time_zone)::date BETWEEN $2::date AND $3::date
        AND NOT EXISTS (SELECT 1 FROM wanted w WHERE tstzrange(w.start, w.finish) = s.during)
      ORDER BY lower(s.during)`,
    [arenaId, from, to],
  )).rows as { id: string; startsAt: Date; riders: string[] }[];
}

/** The daily step: every arena that makes its own slots is brought up to its horizon. */
export async function topUpBranch(c: Tx, branchId: string): Promise<number> {
  const arenas = (await c.query(
    `SELECT id, auto_months AS months, slots_until::text AS until FROM arenas WHERE branch_id = $1 AND auto_months IS NOT NULL AND active AND removed_at IS NULL AND NOT off_site ORDER BY id FOR UPDATE`,
    [branchId],
  )).rows as { id: string; months: number; until: string | null }[];
  let made = 0;
  for (const a of arenas) {
    // With no coach nothing can be made, and the days are left to be made once there is one.
    if (!(await coachesOf(c, a.id)).length) continue;
    const { today, last } = await horizon(c, a.id, a.months);
    const next = a.until ? new Date(Date.parse(`${a.until}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : today;
    const from = next > today ? next : today;
    if (from > last) continue;
    made += await fill(c, a.id, from, last);
    await c.query(`UPDATE arenas SET slots_until = $2 WHERE id = $1`, [a.id, last]);
  }
  return made;
}
