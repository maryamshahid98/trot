import { NotFoundException } from '@nestjs/common';
import { checkHorse, LEVEL_ORDER, MS } from '@saddlio/domain';
import type { Horse, Level, Occurrence } from '@saddlio/domain';
import { loadPolicy } from '../common/policy.ts';
import { dayKeyFor } from '../common/sql.ts';
import type { Tx } from '../common/sql.ts';
import { HORSE_STATUS, RIDE_FORMAT } from '../config/constants.ts';

/**
 * Free times are worked out when someone looks; nothing is made ahead. A time is free when the place is open (its opening times and
 * days, in steps of the ride's length), it has room, a coach of the place is free, and a horse that suits the rider is free. A slot
 * is written only when somebody books the time.
 */

/** Bookings that hold a place, as SQL over the bookings row `b`. */
const HOLDS = `(b.status IN ('confirmed', 'checked_in', 'completed') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))`;
const WINDOW = 8 * MS.day; // enough to count a horse's week and its neighbouring days

export interface FreeTime {
  /** The slot's own id when riders are already in it; otherwise a key naming the place, start and length. */
  id: string;
  date: string;
  startsAt: Date;
  endsAt: Date;
  arenaId: string;
  arenaName: string;
  /** The levels the arena is for; empty when it is open to anybody. */
  arenaLevels: Level[];
  outdoor: boolean;
  coachId: string;
  coachName: string;
  /** Everyone who could take it: its own coach when riders are in, otherwise every coach of the arena who is free. */
  coaches: string[];
  capacity: number;
  booked: number;
  places: number;
}

export const timeKey = (arenaId: string, startsAt: Date, minutes: number) => `${arenaId}_${startsAt.getTime()}_${minutes}`;

/** Which place at one time is filled first: the one with most riders already in, then by name (Arena 1 before Arena 2). */
export const fillFirst = (a: FreeTime, b: FreeTime) => b.booked - a.booked || a.arenaName.localeCompare(b.arenaName, 'en', { numeric: true });

/**
 * Each time once, however many arenas have it: whoever books chooses a time, not an arena. The places are added together, and the
 * id says "any of them", so the arena is chosen when the booking is made. A time only one arena has is left as it is. An arena
 * counts only if there is a coach for it besides those the others need: one coach cannot be in two arenas.
 */
export function oneEachTime(times: FreeTime[]): (FreeTime & { arenaIds: string[] })[] {
  const byTime = new Map<string, FreeTime[]>();
  for (const t of times) {
    const key = `${t.startsAt.getTime()}_${t.endsAt.getTime()}`;
    byTime.set(key, [...(byTime.get(key) ?? []), t]);
  }
  const sum = (list: FreeTime[], of: (t: FreeTime) => number) => list.reduce((n, t) => n + of(t), 0);
  return [...byTime.values()].map((all) => {
    // Which arena each coach would take. Making room for one may move another coach's arena to someone else who can take it.
    const has = new Map<string, FreeTime>();
    const take = (t: FreeTime, tried: Set<string>): boolean => t.coaches.some((coach) => {
      if (tried.has(coach)) return false;
      tried.add(coach);
      const other = has.get(coach);
      if (other && !take(other, tried)) return false;
      has.set(coach, t);
      return true;
    });
    const list = [...all].sort(fillFirst).filter((t) => take(t, new Set()));
    const first = list[0]!;
    const arenaIds = list.map((t) => t.arenaId);
    if (list.length === 1) return { ...first, arenaIds };
    const minutes = (first.endsAt.getTime() - first.startsAt.getTime()) / MS.minute;
    return { ...first, arenaIds, id: `${timeKey(first.arenaId, first.startsAt, minutes)}_any`, capacity: sum(list, (t) => t.capacity), booked: sum(list, (t) => t.booked), places: sum(list, (t) => t.places) };
  });
}

interface Span { from: number; to: number }
const overlaps = (a: Span, b: Span) => a.from < b.to && b.from < a.to;
const span = (r: { startsAt: Date; endsAt: Date }): Span => ({ from: r.startsAt.getTime(), to: r.endsAt.getTime() });
const ageOn = (dob: string, at: number) => {
  const born = new Date(`${dob}T00:00:00Z`);
  const on = new Date(at);
  const before = on.getUTCMonth() < born.getUTCMonth() || (on.getUTCMonth() === born.getUTCMonth() && on.getUTCDate() < born.getUTCDate());
  return on.getUTCFullYear() - born.getUTCFullYear() - (before ? 1 : 0);
};

/** A rider rides only in an arena set for their own level. One with no levels set takes anybody. */
const arenaTakes = (levels: Level[] | null, rider: Level) => !levels?.length || levels.includes(rider);

const said = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0] ?? '');
const titled = (level: Level) => level.charAt(0).toUpperCase() + level.slice(1);

/**
 * Why a rider is offered no time at all for an arena ride, when it is their level: none of the arenas it is held in takes them.
 * Null when level is not the reason (then it is opening times, coach or horses).
 */
export async function whyNoArena(c: Tx, q: { branchId: string; rideTypeId: string; riderId: string }, family: boolean): Promise<string | null> {
  const rider = (await c.query(`SELECT full_name AS name, level FROM riders WHERE id = $1 AND branch_id = $2`, [q.riderId, q.branchId])).rows[0] as { name: string; level: Level } | undefined;
  const places = (await c.query(
    `SELECT t.name AS ride, a.name, a.supported_levels::text[] AS levels
       FROM ride_types t JOIN arenas a ON a.branch_id = t.branch_id AND a.active AND a.removed_at IS NULL AND NOT a.off_site
      WHERE t.id = $2 AND t.branch_id = $1 AND t.active AND t.in_arena
        AND (NOT EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id) OR EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id AND x.arena_id = a.id))
      ORDER BY a.name`, [q.branchId, q.rideTypeId],
  )).rows as { ride: string; name: string; levels: Level[] | null }[];
  if (!rider || !places.length || places.some((p) => arenaTakes(p.levels, rider.level))) return null;
  const levels = [...new Set(places.flatMap((p) => p.levels ?? []))].sort((a, b) => LEVEL_ORDER[a] - LEVEL_ORDER[b]);
  const why = `${places[0]!.ride} is held in ${said(places.map((p) => p.name))}, which ${places.length > 1 ? 'are' : 'is'} for ${said(levels.map(titled))} riders. ${rider.name} is ${titled(rider.level)}.`;
  return `${why} ${family ? 'Please choose another ride or ask the club.' : `Choose another ride, or add ${titled(rider.level)} to the arena's levels.`}`;
}

/** The free times for one ride type from day `from` to day `to` (branch dates), for a particular rider when one is named. */
export async function freeTimes(c: Tx, q: { branchId: string; rideTypeId: string; riderId?: string; from: string; to: string; ignoreRiderClash?: boolean }): Promise<FreeTime[]> {
  const t = (await c.query(
    `SELECT duration_minutes AS minutes, in_arena AS "inArena", min_level AS "minLevel", outdoor_capacity AS "outdoorCapacity", active
       FROM ride_types WHERE id = $1 AND branch_id = $2`, [q.rideTypeId, q.branchId],
  )).rows[0] as { minutes: number; inArena: boolean; minLevel: Level; outdoorCapacity: number | null; active: boolean } | undefined;
  if (!t) throw new NotFoundException('Ride type not found.');
  if (!t.active) return [];

  // The places this ride is ridden in: the arenas it is allowed in, or the outdoor place it names.
  const places = (await c.query(
    `SELECT a.id, a.name, a.off_site AS "offSite", a.max_capacity AS "maxCapacity", a.supported_levels::text[] AS levels,
            ARRAY(SELECT x.coach_id::text FROM arena_coaches x JOIN accounts k ON k.id = x.coach_id AND k.status = 'active' WHERE x.arena_id = a.id ORDER BY x.coach_id) AS coaches
       FROM arenas a JOIN ride_types t ON t.id = $2 AND t.branch_id = a.branch_id
      WHERE a.branch_id = $1 AND a.active AND a.removed_at IS NULL AND t.in_arena = NOT a.off_site
        AND (NOT t.in_arena OR NOT EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id) OR EXISTS (SELECT 1 FROM ride_type_arenas x WHERE x.ride_type_id = t.id AND x.arena_id = a.id))
        AND (NOT t.in_arena OR t.any_arena OR t.min_level = ANY (a.supported_levels))
        AND (t.in_arena OR lower(btrim(t.location)) = lower(a.name))
      ORDER BY a.name`, [q.branchId, q.rideTypeId],
  )).rows as { id: string; name: string; offSite: boolean; maxCapacity: number; levels: Level[] | null; coaches: string[] }[];
  if (!places.length) return [];

  const policy = await loadPolicy(c, q.branchId);
  const wanted = (await c.query(
    `SELECT x.place, x.date, x.start AS "startsAt", x.start + make_interval(mins => $4) AS "endsAt"
       FROM (SELECT a.id AS place, d::date::text AS date, (d::date + h.opens_at + make_interval(mins => k * $4)) AT TIME ZONE br.time_zone AS start
               FROM arenas a JOIN branches br ON br.id = a.branch_id JOIN arena_hours h ON h.arena_id = a.id
              CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d
              CROSS JOIN LATERAL generate_series(0, (extract(epoch FROM h.closes_at - h.opens_at) / 60)::int / $4 - 1) AS k
              WHERE a.id = ANY ($1::uuid[]) AND extract(dow FROM d)::int = ANY (a.slot_weekdays)
                AND ($5::date IS NULL OR d::date <= $5::date)) x
      WHERE x.start > now() ORDER BY x.start, x.place`,
    [places.map((p) => p.id), q.from, q.to, t.minutes, policy.bookUntil],
  )).rows as { place: string; date: string; startsAt: Date; endsAt: Date }[];
  if (!wanted.length) return [];

  const first = wanted[0]!.startsAt.getTime();
  const last = Math.max(...wanted.map((w) => w.endsAt.getTime()));
  const range = [new Date(first), new Date(last)];
  const wide = [new Date(first - WINDOW), new Date(last + WINDOW)];
  const tz = (await c.query(`SELECT time_zone FROM branches WHERE id = $1`, [q.branchId])).rows[0].time_zone as string;
  const dayKeyOf = dayKeyFor(tz);

  // Slots somebody is in. An empty one is as good as not there.
  const slots = (await c.query(
    `SELECT s.id, s.arena_id AS "arenaId", s.coach_id AS "coachId", s.capacity, lower(s.during) AS "startsAt", upper(s.during) AS "endsAt",
            (SELECT count(*)::int FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id WHERE o.slot_id = s.id AND ${HOLDS}) AS booked
       FROM slots s WHERE s.branch_id = $1 AND s.open AND s.during && tstzrange($2::timestamptz, $3::timestamptz)`, [q.branchId, ...range],
  )).rows.filter((s) => s.booked > 0) as { id: string; arenaId: string; coachId: string; capacity: number; startsAt: Date; endsAt: Date; booked: number }[];
  const sessions = (await c.query(
    `SELECT o.arena_id AS "arenaId", o.coach_id AS "coachId", o.slot_id AS "slotId", lower(o.during) AS "startsAt", upper(o.during) AS "endsAt",
            (SELECT count(*)::int FROM bookings b WHERE b.occurrence_id = o.id AND ${HOLDS}) AS riders
       FROM occurrences o WHERE o.branch_id = $1 AND o.status <> 'cancelled' AND o.during && tstzrange($2::timestamptz, $3::timestamptz)`, [q.branchId, ...range],
  )).rows as { arenaId: string; coachId: string; slotId: string | null; startsAt: Date; endsAt: Date; riders: number }[];
  const leave = (await c.query(
    `SELECT staff_account_id AS "coachId", lower(during) AS "startsAt", upper(during) AS "endsAt" FROM staff_unavailability WHERE status = 'approved' AND during && tstzrange($1::timestamptz, $2::timestamptz)`, range,
  )).rows as { coachId: string; startsAt: Date; endsAt: Date }[];
  const closures = (await c.query(
    `SELECT arena_id AS "arenaId", lower(during) AS "startsAt", upper(during) AS "endsAt" FROM arena_closures WHERE arena_id = ANY ($1::uuid[]) AND during && tstzrange($2::timestamptz, $3::timestamptz)`,
    [places.map((p) => p.id), ...range],
  )).rows as { arenaId: string; startsAt: Date; endsAt: Date }[];
  const names = new Map((await c.query(`SELECT id, full_name AS name FROM accounts WHERE id = ANY ($1::uuid[])`, [[...new Set([...places.flatMap((p) => p.coaches), ...slots.map((s) => s.coachId)])]])).rows.map((r) => [r.id as string, r.name as string]));

  const rider = q.riderId
    ? (await c.query(`SELECT level, weight_kg AS "weightKg", date_of_birth::text AS dob FROM riders WHERE id = $1 AND branch_id = $2`, [q.riderId, q.branchId])).rows[0] as { level: Level; weightKg: number | null; dob: string } | undefined
    : undefined;
  if (q.riderId && !rider) throw new NotFoundException('Rider not found.');
  const taken = q.riderId && !q.ignoreRiderClash
    ? (await c.query(
      `SELECT lower(o.during) AS "startsAt", upper(o.during) AS "endsAt" FROM bookings b JOIN occurrences o ON o.id = b.occurrence_id
        WHERE b.rider_id = $1 AND o.status <> 'cancelled' AND ${HOLDS} AND o.during && tstzrange($2::timestamptz, $3::timestamptz)`, [q.riderId, ...range],
    )).rows as { startsAt: Date; endsAt: Date }[]
    : [];

  const horses = (await c.query(
    `SELECT h.id, h.status, h.suitable_levels::text[] AS "suitableLevels", h.levels::text[] AS levels, ARRAY(SELECT r.ride_type_id::text FROM horse_ride_types r WHERE r.horse_id = h.id) AS "rideTypeIds",
            h.max_rider_weight_kg AS "maxRiderWeightKg", h.min_rider_age AS "minRiderAge", h.formats::text[] AS formats, h.max_sessions_per_day AS "maxSessionsPerDay", h.max_sessions_per_week AS "maxSessionsPerWeek", h.min_rest_minutes AS "minRestMinutes"
       FROM horses h WHERE h.branch_id = $1 AND h.status = $2`, [q.branchId, HORSE_STATUS.AVAILABLE],
  )).rows.map((h) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) as unknown as Horse);
  const work = new Map<string, { horseId: string; occurrenceId: string; startsAt: number; endsAt: number }[]>();
  for (const a of (await c.query(
    `SELECT ha.horse_id AS "horseId", ha.occurrence_id AS "occurrenceId", lower(ha.during) AS "startsAt", upper(ha.during) AS "endsAt"
       FROM horse_assignments ha JOIN occurrences o ON o.id = ha.occurrence_id
      WHERE o.branch_id = $1 AND o.status <> 'cancelled' AND ha.during && tstzrange($2::timestamptz, $3::timestamptz)`, [q.branchId, ...wide],
  )).rows) {
    const list = work.get(a.horseId) ?? [];
    list.push({ horseId: a.horseId, occurrenceId: a.occurrenceId, startsAt: a.startsAt.getTime(), endsAt: a.endsAt.getTime() });
    work.set(a.horseId, list);
  }

  const horsesFree = (arenaLevels: Level[] | null, at: Span) => {
    const occurrence = { id: 'new', startsAt: at.from, endsAt: at.to, format: RIDE_FORMAT } as unknown as Occurrence;
    return horses.filter((horse) => checkHorse({
      horse, occurrence, arenaLevels: arenaLevels ?? undefined, rideTypeId: q.rideTypeId, policy, dayKeyOf,
      // The horse must suit the ride's own level and, when the rider is known, the rider too.
      riderLevels: rider ? [t.minLevel, rider.level] : [t.minLevel],
      riders: rider ? [{ weightKg: rider.weightKg ?? undefined, ageYears: ageOn(rider.dob, at.from) }] : [],
      assignments: work.get(horse.id) ?? [],
    }).allowed).length;
  };

  const out: FreeTime[] = [];
  for (const [i, w] of wanted.entries()) {
    const place = places.find((p) => p.id === w.place)!;
    // A rider is offered only the arenas set for their own level.
    if (rider && !arenaTakes(place.levels, rider.level)) continue;
    const at = span(w);
    if (closures.some((k) => k.arenaId === place.id && overlaps(span(k), at))) continue;
    // A class or ride put on the calendar by hand has the place to itself.
    if (sessions.some((s) => !s.slotId && s.arenaId === place.id && overlaps(span(s), at))) continue;
    if (taken.some((x) => overlaps(span(x), at))) continue;
    const away = (coach: string) => leave.some((l) => l.coachId === coach && overlaps(span(l), at));
    // Riders already in at this time share the slot, its coach and its places.
    const shared = slots.find((s) => s.arenaId === place.id && s.startsAt.getTime() === at.from && s.endsAt.getTime() >= at.to);
    const busy = (coach: string) => slots.some((s) => s.id !== shared?.id && s.coachId === coach && overlaps(span(s), at))
      || sessions.some((s) => !s.slotId && s.coachId === coach && overlaps(span(s), at));
    let coachId = shared?.coachId;
    if (coachId ? away(coachId) : !place.coaches.length) continue;
    // The coaches take turns; one who is busy or away is passed over for the next.
    for (let k = 0; !coachId && k < place.coaches.length; k++) {
      const next = place.coaches[(i + k) % place.coaches.length]!;
      if (!busy(next) && !away(next)) coachId = next;
    }
    if (!coachId) continue;
    const coaches = shared ? [coachId] : [coachId, ...place.coaches.filter((x) => x !== coachId && !busy(x) && !away(x))];
    const size = place.offSite ? (t.outdoorCapacity ?? place.maxCapacity) : place.maxCapacity;
    // Rides in the same place share its capacity, whatever their type or length.
    const inPlace = sessions.filter((s) => s.arenaId === place.id && overlaps(span(s), at)).reduce((n, s) => n + s.riders, 0);
    let free = size - inPlace;
    if (shared) free = Math.min(free, shared.capacity - shared.booked);
    free = Math.min(free, horsesFree(place.levels, at));
    if (free <= 0) continue;
    const booked = shared?.booked ?? 0;
    out.push({
      id: shared?.id ?? timeKey(place.id, w.startsAt, t.minutes), date: w.date, startsAt: w.startsAt, endsAt: w.endsAt, arenaId: place.id, arenaName: place.name, arenaLevels: place.levels ?? [], outdoor: place.offSite,
      coachId, coachName: names.get(coachId) ?? '', coaches, capacity: booked + free, booked, places: free,
    });
  }
  return out;
}
