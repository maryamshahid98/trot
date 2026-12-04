import { tr } from '../i18n';
import { Fragment, useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { OCCURRENCE_STATUS, ROLE } from '../constants';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, todayLocal, weekStart } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence, Slot } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Load, PageHead, Tabs, useToast } from '../ui/kit';
import { useArenas, useStaff } from '../ui/pickers';
import { BookSlots } from './BookSlots';
import { ClassDialog } from './ClassDialog';
import { Reviews } from './Reviews';
import { SlotDialog } from './SlotDialog';

/** One tile on the grid: an open slot with whatever is booked in it, or a ride scheduled on its own. */
type Tile = { key: string; startsAt: string; arenaName: string; coachName: string } & ({ slot: Slot; rides: Occurrence[] } | { slot?: undefined; ride: Occurrence });

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const OUTDOOR = 'outdoor';
const timeOf = (t: Tile): string => fmtTime(t.startsAt);
const free = (o: Occurrence): number => (o.places ?? o.capacity) - o.booked;

/** One day of slots: the arenas across the top with their skill levels, the times down the side. */
export function Calendar() {
  const { can, user } = useAuth();
  // A coach marks only their own rides, so only those are shown to them.
  const own = <T extends { coachId?: string | null }>(list: T[]) => (user?.role === ROLE.COACH ? list.filter((x) => x.coachId === user.id) : list);
  const { branchId, branch } = useBranch();
  const today = todayLocal();
  const [openedAt] = useState(() => Date.now());
  const [day, setDay] = useState(today);
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [openRide, setOpenRide] = useState<Occurrence | null>(null);
  const [dlg, setDlg] = useState<'open' | 'book' | null>(null);
  const start = weekStart(day);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const period = qs({ branchId, from: dayStartIso(day), to: dayEndIso(day) });
  const arenas = useArenas();
  const slots = useQuery<{ slots: Slot[] }>(branchId ? `/slots${period}` : null);
  const rides = useQuery<Occurrence[]>(branchId ? `/schedule${period}&kind=ride` : null);
  const reload = () => { slots.reload(); rides.reload(); };
  const done = () => { setDlg(null); reload(); };

  const tilesFrom = (open: Slot[], list: Occurrence[]): Tile[] => {
    const ids = new Set(open.map((s) => s.id));
    return [
      ...open.map((s): Tile => ({ key: s.id, startsAt: s.startsAt, arenaName: s.arenaName, coachName: s.coachName, slot: s, rides: list.filter((o) => o.slotId === s.id && o.status !== OCCURRENCE_STATUS.CANCELLED) })),
      // Rides with no slot (made before slots), and cancelled or closed ones, are left as they were.
      ...list.filter((o) => (o.slotId ? !ids.has(o.slotId) && o.status !== OCCURRENCE_STATUS.CANCELLED : true)).map((o): Tile => ({ key: o.id, startsAt: o.startsAt, arenaName: o.arenaName, coachName: o.coachName, ride: o })),
    ];
  };

  const tile = (t: Tile, usualCoach: string | undefined) => {
    const coach = t.coachName === usualCoach ? '' : t.coachName;
    if (t.slot) {
      const { capacity } = t.slot;
      const left = Math.max(0, capacity - t.slot.booked);
      const booked = t.rides.filter((r) => r.booked > 0).map((r) => `${r.title} × ${r.booked}`).join(', ');
      const note = [coach, t.slot.outsideTimings ? tr('Outside timings') : ''].filter(Boolean).join(' · ');
      const state = t.slot.blocked ? 'blocked' : left <= 0 ? 'full' : t.slot.booked ? 'part' : 'open';
      return (
        <button key={t.key} className={`slot-tile ${state}${Date.parse(t.startsAt) <= openedAt ? ' past' : ''}`} onClick={() => setOpenSlot(t.slot.id)}>
          <span className="slot-line">
            <b>{t.slot.blocked ? tr('Blocked') : left <= 0 ? tr('Full') : `${left} ${tr('free')}`}</b>
            {/* One dot for each place, filled when taken. */}
            {capacity <= 8 ? <span className="dots" aria-hidden>{Array.from({ length: capacity }, (_, i) => <i key={i} className={i < t.slot.booked ? 'on' : ''} />)}</span> : <span className="sub">{t.slot.booked}/{capacity}</span>}
          </span>
          {booked && <span className="slot-note">{booked}</span>}
          {note && <span className="slot-note sub">{note}</span>}
        </button>
      );
    }
    const o = t.ride;
    return (
      <button key={t.key} className={`ev ev-${o.format}${o.rideTypeId ? ' ride' : ''} ${o.status}`} onClick={() => setOpenRide(o)}>
        <b className="ev-title">{o.title}{o.seriesId ? <span className="repeat-mark" role="img" aria-label="repeats" title="Part of a repeating series"> ↻</span> : null}</b>
        <span className="ev-meta">{[free(o) <= 0 ? tr('Full') : `${free(o)} ${tr('free')}`, coach, o.status !== 'published' ? label(o.status) : ''].filter(Boolean).join(' · ')}</span>
      </button>
    );
  };

  return (
    <>
      <PageHead title="Slots" sub={`${branch?.name ?? ''} · ${fmtDay(dayStartIso(day))}`} actions={<>
        {can('POST /slots') && <Btn small onClick={() => setDlg('open')}>Add slot</Btn>}
        {can('POST /slots/:/bookings') && <Btn small kind="primary" onClick={() => setDlg('book')}>New booking</Btn>}
      </>} />
      <div className="page">
        <Reviews branchId={branchId} onChanged={reload} />
        <div className="actions slot-days">
          <Btn small onClick={() => setDay(addDays(day, -7))}>‹</Btn>
          <Tabs tabs={weekDays.map((d) => ({ id: d, label: fmtDay(dayStartIso(d)) }))} value={day} onChange={setDay} />
          <Btn small onClick={() => setDay(addDays(day, 7))}>›</Btn>
          {day !== today && <Btn small onClick={() => setDay(today)}>Today</Btn>}
        </div>
        <Load q={slots}>{(s) => (
          <Load q={rides}>{(events) => {
            const mineSlots = own(s.slots);
            const tiles = tilesFrom(mineSlots, own(events ?? []));
            if (!tiles.length) return <div className="empty">{tr('No slots on this day. Set up an arena under Arena Setup, or add a slot.')}</div>;
            const names = [...new Set(tiles.map((t) => t.arenaName))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            const columns = names.map((name) => {
              const arena = arenas.data?.arenas.find((a) => a.name === name);
              return { name, levels: arena?.supportedLevels.map(label).join(', '), coach: arena?.coaches.length === 1 ? arena.coaches[0]!.name : undefined };
            });
            const times = [...new Set(tiles.map(timeOf))].sort();
            const open = mineSlots.filter((x) => !x.blocked && Date.parse(x.startsAt) > openedAt);
            const places = open.reduce((n, x) => n + Math.max(0, x.capacity - x.booked), 0);
            const bookedToday = mineSlots.reduce((n, x) => n + x.booked, 0);
            return (
              <div className="sched-card">
                <div className="slot-summary">
                  <span><b>{bookedToday}</b> {tr('booked')}</span>
                  <span><b>{places}</b> {tr('places still free')}</span>
                  <span className="slot-key"><i className="open" /> {tr('Free')} <i className="part" /> {tr('Has riders')} <i className="full" /> {tr('Full')}</span>
                </div>
                <div className="sched-wrap">
                  <div className="sched" style={{ gridTemplateColumns: `56px repeat(${columns.length}, minmax(160px, 1fr))` }}>
                    <span />
                    {columns.map((c) => (
                      <div key={c.name} className="sched-h arena-head">
                        <b>{c.name}</b>
                        {c.levels && <span className="arena-level">{c.levels}</span>}
                        {c.coach && <span className="sub">{c.coach}</span>}
                      </div>
                    ))}
                    {times.map((time) => (
                      <Fragment key={time}>
                        <span className="sched-t">{time}</span>
                        {columns.map((c) => {
                          const here = tiles.filter((t) => timeOf(t) === time && t.arenaName === c.name);
                          return <div key={c.name} className={`slot${here.length ? ' has' : ''}`}>{here.map((t) => tile(t, c.coach))}</div>;
                        })}
                      </Fragment>
                    ))}
                  </div>
                </div>
              </div>
            );
          }}</Load>
        )}</Load>
      </div>
      {openSlot && (() => {
        const s = slots.data?.slots.find((x) => x.id === openSlot);
        return s ? <SlotDialog slot={s} rides={(rides.data ?? []).filter((o) => o.slotId === s.id && o.status !== OCCURRENCE_STATUS.CANCELLED)} onClose={() => setOpenSlot(null)} onChanged={reload} /> : null;
      })()}
      {openRide && <ClassDialog occ={openRide} onClose={() => setOpenRide(null)} onChanged={reload} />}
      {dlg === 'book' && <BookSlots day={day >= today ? day : undefined} onClose={() => setDlg(null)} onDone={done} />}
      {dlg === 'open' && <ExtraSlot day={day} onClose={() => setDlg(null)} onDone={done} />}
    </>
  );
}

const minutesOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/**
 * What the arena timings do not make: a one-off slot in an arena, or outdoor slots, which have no timings of their own and so can be
 * added over several days. Regular arena slots come from Arena Setup.
 */
function ExtraSlot({ day, onClose, onDone }: { day: string; onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const arenas = useArenas();
  const coaches = useStaff('coach');
  const toast = useToast();
  const outdoor = (v: Record<string, unknown>) => v.arenaId === OUTDOOR;
  const indoor = (v: Record<string, unknown>) => v.arenaId !== OUTDOOR;
  const more = (v: Record<string, unknown>) => v.more === true;
  // A coach is asked for only when the place has none of its own, or under More options.
  const needsCoach = (v: Record<string, unknown>) => outdoor(v) || more(v) || arenas.data?.arenas.find((a) => a.id === v.arenaId)?.coaches.length === 0;
  return (
    <FormDialog title="Add slot" submit="Add" onClose={onClose} onDone={onDone}
      initial={{ date: day, from: day, to: day, minutes: '60', weekdays: WEEKDAYS.map((_, i) => String(i)) }}
      fields={[
        { name: 'arenaId', label: 'Where', type: 'select', required: true, options: [...arenas.options, { value: OUTDOOR, label: 'Outdoor location' }], hint: 'Regular arena slots are set under Arena Setup > Timings and slots.' },
        { name: 'date', label: 'Date', type: 'date', required: true, showIf: indoor },
        { name: 'start', label: 'Starts', type: 'time', required: true, showIf: indoor },
        { name: 'location', label: 'Location', type: 'text', required: true, hint: 'For example the beach or the desert.', showIf: outdoor },
        { name: 'from', label: 'From date', type: 'date', required: true, showIf: outdoor }, { name: 'to', label: 'To date', type: 'date', required: true, showIf: outdoor },
        { name: 'weekdays', label: 'Days', type: 'checks', options: WEEKDAYS.map((d, i) => ({ value: String(i), label: d })), showIf: outdoor },
        { name: 'startTime', label: 'First slot starts', type: 'time', required: true, showIf: outdoor },
        { name: 'endTime', label: 'Last slot ends by', type: 'time', required: true, showIf: outdoor },
        { name: 'minutes', label: 'Slot length (minutes)', type: 'number', required: true, min: 15 },
        { name: 'more', label: 'More options', type: 'checkbox' },
        { name: 'capacity', label: 'Capacity (riders)', type: 'number', min: 1, hint: 'Empty uses the arena capacity.', showIf: more },
        { name: 'coachIds', label: 'Coach', type: 'multiselect', options: coaches.nameOptions, blank: 'The arena’s coaches', hint: 'Needed outdoors, and for an arena with no coach of its own.', showIf: needsCoach },
      ]}
      onSubmit={async (v) => {
        const minutes = Number(v.minutes);
        const one = indoor(v);
        const end = one ? minutesOf(String(v.start)) + minutes : 0;
        if (one && end >= 24 * 60) throw new Error('The slot must end before midnight.');
        const r = await post<{ created: number; skipped: { reason: string }[] }>('/slots', {
          branchId, minutes,
          ...(one ? { arenaId: v.arenaId, from: v.date, to: v.date, startTime: v.start, endTime: clock(end) }
            : { location: v.location, from: v.from, to: v.to, weekdays: (v.weekdays as string[]).map(Number), startTime: v.startTime, endTime: v.endTime }),
          ...(v.capacity ? { capacity: Number(v.capacity) } : {}),
          ...((v.coachIds as string[]).length ? { coachIds: v.coachIds } : {}),
        });
        const why = [...new Set(r.skipped.map((x) => x.reason))].join(' ');
        // Nothing made: stay on the form and say why.
        if (!r.created) throw new Error(why || 'No slot could be added.');
        toast(`${r.created} ${r.created === 1 ? 'slot' : 'slots'} added${r.skipped.length ? `, ${r.skipped.length} skipped. ${why}` : ''}`);
      }} />
  );
}
