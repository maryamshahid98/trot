// An arena is open in one or more parts of the day, the same every day: [{ from: '08:00', to: '11:00' }, { from: '17:00', to: '20:00' }].
// A session must fit inside one of them. An arena with no slots has no limit. Times are "HH:MM" on the branch's own clock.
export interface Slot { from: string; to: string }

/** SQL for an arena's slots, as a JSON list ordered by opening time. `arenaId` is the SQL expression for the arena's id. */
export const slotsSql = (arenaId: string) =>
  `coalesce((SELECT json_agg(json_build_object('from', to_char(h.opens_at, 'HH24:MI'), 'to', to_char(h.closes_at, 'HH24:MI')) ORDER BY h.opens_at) FROM arena_hours h WHERE h.arena_id = ${arenaId}), '[]'::json)`;

/** True when a session from `from` to `to` (same day) lies inside one slot, or the arena has none. */
export const fitsSlots = (slots: readonly Slot[], from: string, to: string) => slots.length === 0 || slots.some((s) => from >= s.from && to <= s.to);

/** "08:00 to 11:00 and 17:00 to 20:00" */
export const slotsText = (slots: readonly Slot[]) => slots.map((s) => `${s.from} to ${s.to}`).join(' and ');
