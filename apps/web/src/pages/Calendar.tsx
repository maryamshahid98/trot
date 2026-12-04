import { tr } from '../i18n';
import { Fragment, useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { OCCURRENCE_STATUS } from '../constants';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, todayLocal, weekStart } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence, Slot } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Load, PageHead, Tabs, useToast } from '../ui/kit';
import { useArenas, useStaff } from '../ui/pickers';
import { ClassDialog } from './ClassDialog';
import { Reviews } from './Reviews';
import { SlotDialog } from './SlotDialog';

type View = 'week' | 'day' | 'arena' | 'coach';
interface Column { key: string; head: string; today: boolean; mine: (t: Tile) => boolean }
/** One tile on the grid: an open slot with whatever is booked in it, or a ride scheduled on its own. */
type Tile = { key: string; startsAt: string; arenaName: string; coachName: string } & ({ slot: Slot; rides: Occurrence[] } | { slot?: undefined; ride: Occurrence });

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const OUTDOOR = 'outdoor';
const hourOf = (t: Tile): number => Number(fmtTime(t.startsAt).slice(0, 2));
const free = (o: Occurrence): number => (o.places ?? o.capacity) - o.booked;

/** The slots as a grid: the days (or the arenas, or the coaches) across the top, the hours down the side, a coloured tile for each slot. */
export function Calendar() {
  const { can } = useAuth();
  const { branchId, branch } = useBranch();
  const [view, setView] = useState<View>('week');
  const [start, setStart] = useState(() => weekStart(todayLocal()));
  const [day, setDay] = useState(() => todayLocal());
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [openRide, setOpenRide] = useState<Occurrence | null>(null);
  const [dlg, setDlg] = useState<'open' | null>(null);
  const today = todayLocal();
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const from = view === 'week' ? start : day;
  const to = view === 'week' ? addDays(start, 6) : day;
  const period = qs({ branchId, from: dayStartIso(from), to: dayEndIso(to) });
  const slots = useQuery<{ slots: Slot[] }>(branchId ? `/slots${period}` : null);
  const rides = useQuery<Occurrence[]>(branchId ? `/schedule${period}&kind=ride` : null);
  const onDay = (d: string, t: Tile) => dayStartIso(d) <= new Date(t.startsAt).toISOString() && new Date(t.startsAt).toISOString() < dayEndIso(d);
  const reload = () => { slots.reload(); rides.reload(); };
  const done = () => { setDlg(null); reload(); };

  const pick = (next: View) => {
    if (next !== 'week' && view === 'week') setDay(weekDays.includes(today) ? today : start);
    if (next === 'week' && view !== 'week') setStart(weekStart(day));
    setView(next);
  };
  const step = (n: number) => (view === 'week' ? setStart(addDays(start, 7 * n)) : setDay(addDays(day, n)));
  const goToday = () => { setStart(weekStart(today)); setDay(today); };

  const tilesFrom = (open: Slot[], list: Occurrence[]): Tile[] => {
    const ids = new Set(open.map((s) => s.id));
    return [
      ...open.map((s): Tile => ({ key: s.id, startsAt: s.startsAt, arenaName: s.arenaName, coachName: s.coachName, slot: s, rides: list.filter((o) => o.slotId === s.id && o.status !== OCCURRENCE_STATUS.CANCELLED) })),
      // Rides with no slot (made before slots), and cancelled or closed ones, are left as they were.
      ...list.filter((o) => (o.slotId ? !ids.has(o.slotId) && o.status !== OCCURRENCE_STATUS.CANCELLED : true)).map((o): Tile => ({ key: o.id, startsAt: o.startsAt, arenaName: o.arenaName, coachName: o.coachName, ride: o })),
    ];
  };

  const columnsFor = (tiles: Tile[]): Column[] => {
    if (view === 'week') return weekDays.map((d) => ({ key: d, head: fmtDay(dayStartIso(d)), today: d === today, mine: (t) => onDay(d, t) }));
    if (view === 'day') return [{ key: day, head: fmtDay(dayStartIso(day)), today: day === today, mine: () => true }];
    const names = [...new Set(tiles.map((t) => (view === 'arena' ? t.arenaName : t.coachName)))].sort((a, b) => a.localeCompare(b));
    return names.map((n) => ({ key: n, head: n, today: false, mine: (t) => (view === 'arena' ? t.arenaName : t.coachName) === n }));
  };

  const where = (t: Tile) => (view === 'arena' ? t.coachName : view === 'coach' ? t.arenaName : `${t.arenaName} · ${t.coachName}`);
  const tile = (t: Tile) => {
    if (t.slot) {
      const left = t.slot.capacity - t.slot.booked;
      const booked = t.rides.filter((r) => r.booked > 0).map((r) => `${r.title} × ${r.booked}`).join(', ');
      return (
        <button key={t.key} className="ev ride" onClick={() => setOpenSlot(t.slot.id)}>
          <span className="ev-time">{fmtTime(t.startsAt)}</span>
          <span className={`ev-free${left <= 0 || t.slot.blocked ? ' full' : ''}`}>{t.slot.blocked ? tr('Blocked') : left <= 0 ? tr('Full') : `${left} ${tr('free')}`}</span>
          <b className="ev-title">{booked || tr('Open slot')}</b>
          <span className="ev-meta">{where(t)}{t.slot.outsideTimings ? ` · ${tr('Outside timings')}` : ''}</span>
        </button>
      );
    }
    const o = t.ride;
    return (
      <button key={t.key} className={`ev ev-${o.format}${o.rideTypeId ? ' ride' : ''} ${o.status}`} onClick={() => setOpenRide(o)}>
        <span className="ev-time">{fmtTime(o.startsAt)}</span>
        <span className={`ev-free${free(o) <= 0 ? ' full' : ''}`}>{free(o) <= 0 ? tr('Full') : `${free(o)} ${tr('free')}`}</span>
        <b className="ev-title">{o.title}{o.seriesId ? <span className="repeat-mark" role="img" aria-label="repeats" title="Part of a repeating series"> ↻</span> : null}</b>
        <span className="ev-meta">{where(t)}{o.status !== 'published' ? ` · ${label(o.status)}` : ''}</span>
      </button>
    );
  };

  return (
    <>
      <PageHead title="Slots" sub={`${branch?.name ?? ''} · ${view === 'week' ? `${tr('week of')} ${fmtDay(dayStartIso(start))}` : fmtDay(dayStartIso(day))}`} actions={
        <>
          <Tabs tabs={[{ id: 'week', label: 'Week' }, { id: 'day', label: 'Day' }, { id: 'arena', label: 'By arena' }, { id: 'coach', label: 'By coach' }]} value={view} onChange={pick} />
        </>
      } />
      <div className="page">
        <Reviews branchId={branchId} onChanged={reload} />
        <div className="actions">
          <Btn small onClick={() => step(-1)}>‹ {tr(view === 'week' ? 'Week' : 'Day')}</Btn>
          <Btn small onClick={goToday}>Today</Btn>
          <Btn small onClick={() => step(1)}>{tr(view === 'week' ? 'Week' : 'Day')} ›</Btn>
          <span style={{ flex: 1 }} />
          {can('POST /slots') && <Btn small onClick={() => setDlg('open')}>Add extra slot</Btn>}
        </div>
        <Load q={slots}>{(s) => (
          <Load q={rides}>{(events) => {
            const tiles = tilesFrom(s.slots, events ?? []);
            const cols = columnsFor(tiles);
            if (!tiles.length) return <div className="empty">{tr('No slots for this time. Set up an arena under Arena Setup, or add an extra slot.')}</div>;
            const hours = tiles.map(hourOf);
            const first = Math.min(...hours);
            const last = Math.max(...hours);
            const rows = Array.from({ length: last - first + 1 }, (_, i) => first + i);
            return (
              <div className="sched-card">
                <div className="sched-wrap">
                  <div className="sched" style={{ gridTemplateColumns: `56px repeat(${cols.length}, minmax(${view === 'day' ? 240 : 128}px, 1fr))` }}>
                    <span />
                    {cols.map((c) => <div key={c.key} className={`sched-h${c.today ? ' today' : ''}`}>{c.head}</div>)}
                    {rows.map((h) => (
                      <Fragment key={h}>
                        <span className="sched-t">{String(h).padStart(2, '0')}:00</span>
                        {cols.map((c) => {
                          const here = tiles.filter((t) => hourOf(t) === h && c.mine(t)).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.arenaName.localeCompare(b.arenaName));
                          return <div key={c.key} className={`slot${here.length ? ' has' : ''}`}>{here.map(tile)}</div>;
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
      {dlg === 'open' && <ExtraSlot day={view === 'week' ? (weekDays.includes(today) ? today : start) : day} onClose={() => setDlg(null)} onDone={done} />}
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
  return (
    <FormDialog title="Add extra slot" submit="Add" onClose={onClose} onDone={onDone}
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
        { name: 'capacity', label: 'Capacity (riders)', type: 'number', min: 1, hint: 'Empty uses the arena capacity.' },
        { name: 'coachIds', label: 'Coach', type: 'multiselect', options: coaches.nameOptions, blank: 'The arena’s coaches', hint: 'Needed outdoors, and for an arena with no coach of its own.' },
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
