import { Fragment, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { OCCURRENCE_STATUS, ROLE } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, todayLocal, weekStart } from '../lib/format';
import type { Occurrence, Slot } from '../lib/types';
import { qs, useQuery } from '../lib/useApi';
import { Btn, Card, Load, Tabs } from '../ui/kit';
import { ClassDialog } from './ClassDialog';
import { SlotDialog } from './SlotDialog';

/** What the calendar is showing; the dashboard's figures follow it. */
export interface Shown { view: 'day' | 'week'; day: string }
export const daysShown = ({ view, day }: Shown): string[] => {
  const start = view === 'week' ? weekStart(day) : day;
  return Array.from({ length: view === 'week' ? 7 : 1 }, (_, i) => addDays(start, i));
};
interface Place { id: string; name: string; outdoor: boolean; hours: { from: string; to: string }[] }
/** A time nobody has booked: no slot is made until somebody does. */
interface Free { arenaId: string; arenaName: string; startsAt: string; endsAt: string; blocked: string | null }
/** One box on the grid: a booked slot, a ride scheduled outside any slot, or a free time. */
type Tile = { key: string; startsAt: string; endsAt: string; arenaName: string; coachId: string } &
  ({ slot: Slot; ride?: undefined; free?: undefined } | { slot?: undefined; ride: Occurrence; free?: undefined } | { slot?: undefined; ride?: undefined; free: Free });
interface Column { key: string; head: string; today: boolean; mine: (t: Tile) => boolean }

const hourOf = (time: string): number => Number(time.slice(0, 2));
/** The last hour row a closing time reaches: closing at 11:00 needs no 11:00 row. */
const lastRow = (time: string): number => (time.slice(3, 5) === '00' ? hourOf(time) - 1 : hourOf(time));

/** Times down the side; for a day the arenas across the top, for a week the days, of all arenas or one. Each booked box names the ride, the coach and the riders. */
export function DashboardCalendar({ showing, onShow, onChanged }: { showing: Shown; onShow: (next: Shown) => void; onChanged: () => void }) {
  const { user } = useAuth();
  const { branchId } = useBranch();
  const { view, day } = showing;
  const setDay = (next: string) => onShow({ view, day: next });
  const setView = (next: Shown['view']) => onShow({ view: next, day });
  const [arena, setArena] = useState('');
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [openRide, setOpenRide] = useState<Occurrence | null>(null);
  const today = todayLocal();
  const days = daysShown(showing);
  const start = days[0]!;
  const period = qs({ branchId, from: dayStartIso(start), to: dayEndIso(days[days.length - 1]!) });
  const slots = useQuery<{ slots: Slot[] }>(branchId ? `/slots${period}` : null);
  const rides = useQuery<Occurrence[]>(branchId ? `/schedule${period}&kind=ride` : null);
  const plan = useQuery<{ places: Place[]; times: Free[] }>(branchId ? `/calendar${qs({ branchId, from: start, to: days[days.length - 1]! })}` : null);
  const reload = () => { slots.reload(); rides.reload(); plan.reload(); onChanged(); };

  const tilesFrom = (open: Slot[], list: Occurrence[], free: Free[]): Tile[] => {
    const ids = new Set(open.map((s) => s.id));
    const all: Tile[] = [
      // An empty slot is the same as a free time.
      ...open.filter((s) => s.booked > 0).map((s): Tile => ({ key: s.id, startsAt: s.startsAt, endsAt: s.endsAt, arenaName: s.arenaName, coachId: s.coachId, slot: s })),
      ...list.filter((o) => (o.slotId ? !ids.has(o.slotId) && o.status !== OCCURRENCE_STATUS.CANCELLED : true))
        .map((o): Tile => ({ key: o.id, startsAt: o.startsAt, endsAt: o.endsAt, arenaName: o.arenaName, coachId: o.coachId, ride: o })),
      ...free.map((f): Tile => ({ key: `${f.arenaId}-${f.startsAt}`, startsAt: f.startsAt, endsAt: f.endsAt, arenaName: f.arenaName, coachId: '', free: f })),
    ];
    // A coach's calendar is their own.
    return user?.role === ROLE.COACH ? all.filter((t) => t.coachId === user.id) : all;
  };

  const box = (t: Tile, withArena: boolean) => {
    if (t.free) {
      return (
        <div key={t.key} className={`ev ${t.free.blocked ? 'blocked' : 'open'}`} title={t.free.blocked ? tr(t.free.blocked) : undefined}>
          <span className="ev-time">{fmtTime(t.startsAt)}–{fmtTime(t.endsAt)}</span>
          {withArena && <b className="ev-title">{t.arenaName}</b>}
          <span className="ev-title">{t.free.blocked ? tr('Blocked') : tr('Free')}</span>
        </div>
      );
    }
    const { slot, ride } = t;
    const booked = slot ? slot.booked : ride.booked;
    const places = slot ? slot.capacity : (ride.places ?? ride.capacity);
    const full = places > 0 && booked >= places;
    const coach = slot ? slot.coachName : ride.coachName;
    // Riders of different ride types can share a slot: each ride's name stands over its own riders.
    const groups = slot ? (rides.data ?? []).filter((o) => o.slotId === slot.id && o.status !== OCCURRENCE_STATUS.CANCELLED && o.booked > 0) : [ride];
    const state = slot?.blocked ? 'blocked' : ride?.status === OCCURRENCE_STATUS.CANCELLED ? 'cancelled' : full ? 'full' : booked ? 'ride' : 'open';
    return (
      <button key={t.key} className={`ev ${state}`} onClick={() => (slot ? setOpenSlot(slot.id) : setOpenRide(ride))}>
        <span className="ev-time">{fmtTime(t.startsAt)}–{fmtTime(t.endsAt)}</span>
        <span className={`ev-free${full ? ' full' : ''}`}>{slot?.blocked ? tr('Blocked') : `${booked}/${places}`}</span>
        {withArena && <b className="ev-title">{t.arenaName}</b>}
        <span className="ev-meta">{tr('Coach')}: {coach}</span>
        {groups.map((g) => (
          <Fragment key={g.id}>
            <span className="ev-name">{g.title}</span>
            {g.riders && g.riders.length > 0 && <ul className="ev-riders">{g.riders.map((name, i) => <li key={`${name}-${i}`}>{name}</li>)}</ul>}
          </Fragment>
        ))}
        {!booked && <span className="ev-title">{tr('No riders yet')}</span>}
        {ride && ride.status !== OCCURRENCE_STATUS.PUBLISHED && <span className="ev-meta">{label(ride.status)}</span>}
        {slot?.outsideTimings && <span className="ev-meta">{tr('Outside timings')}</span>}
      </button>
    );
  };

  const when = view === 'week' ? `${fmtDay(dayStartIso(start))} – ${fmtDay(dayStartIso(days[6]!))}` : fmtDay(dayStartIso(day));
  const step = view === 'week' ? 7 : 1;

  return (
    <Card title="Schedule" flex>
      <div className="cal-bar">
        <Btn small label={view === 'week' ? 'Previous week' : 'Previous day'} onClick={() => setDay(addDays(day, -step))}>‹</Btn>
        <Btn small onClick={() => setDay(today)}>Today</Btn>
        <Btn small label={view === 'week' ? 'Next week' : 'Next day'} onClick={() => setDay(addDays(day, step))}>›</Btn>
        <b>{when}</b>
        <span className="cal-views"><Tabs tabs={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }]} value={view} onChange={setView} /></span>
      </div>
      <Load q={plan}>{(p) => (<Load q={slots}>{(s) => (
        <Load q={rides}>{(events) => {
          const tiles = tilesFrom(s.slots, events ?? [], p.times);
          // Arenas, then outdoor places (as the server sends them), then anywhere else something is on.
          const names = [...new Set([...p.places.map((x) => x.name), ...tiles.map((t) => t.arenaName)])];
          const placeName = (n: string) => (p.places.some((x) => x.name === n && x.outdoor) ? `${n} (${tr('outdoor')})` : n);
          if (!names.length) return <div className="empty">{tr('Nothing is scheduled.')}</div>;
          // A week starts on all arenas; empty means all.
          const chosen = names.includes(arena) ? arena : '';
          const all = view === 'week' && !chosen;
          const shown = view === 'week' && chosen ? tiles.filter((t) => t.arenaName === chosen) : tiles;
          const cols: Column[] = view === 'week'
            ? days.map((d) => ({ key: d, head: fmtDay(dayStartIso(d)), today: d === today, mine: (t) => t.startsAt >= dayStartIso(d) && t.startsAt < dayEndIso(d) }))
            : names.map((n) => ({ key: n, head: placeName(n), today: false, mine: (t) => t.arenaName === n }));
          // The hours run over the arenas' opening times, stretched to hold anything outside them.
          const hours = p.places.filter((x) => view === 'day' || !chosen || x.name === chosen).flatMap((x) => x.hours);
          const first = Math.min(...hours.map((h) => hourOf(h.from)), ...shown.map((t) => hourOf(fmtTime(t.startsAt))));
          const last = Math.max(...hours.map((h) => lastRow(h.to)), ...shown.map((t) => hourOf(fmtTime(t.startsAt))));
          const rows = last >= first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [];
          return (
            <>
              {view === 'week' && <div className="cal-bar"><Tabs tabs={[{ id: '', label: 'All places' }, ...names.map((n) => ({ id: n, label: placeName(n) }))]} value={chosen} onChange={setArena} /></div>}
              {!shown.length && <div className="empty">{tr('Nothing is scheduled.')}</div>}
              {rows.length > 0 && (
                <div className="sched-wrap">
                  <div className="sched cal" style={{ gridTemplateColumns: `56px repeat(${cols.length}, minmax(150px, 1fr))` }}>
                    <span />
                    {cols.map((c) => <div key={c.key} className={`sched-h${c.today ? ' today' : ''}`} title={c.head}>{c.head}</div>)}
                    {rows.map((h) => (
                      <Fragment key={h}>
                        <span className="sched-t">{String(h).padStart(2, '0')}:00</span>
                        {cols.map((c) => {
                          const here = shown.filter((t) => hourOf(fmtTime(t.startsAt)) === h && c.mine(t)).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.arenaName.localeCompare(b.arenaName));
                          return <div key={c.key} className={`slot${here.length ? ' has' : ''}`}>{here.map((t) => box(t, all))}</div>;
                        })}
                      </Fragment>
                    ))}
                  </div>
                </div>
              )}
            </>
          );
        }}</Load>
      )}</Load>)}</Load>
      {openSlot && (() => {
        const s = slots.data?.slots.find((x) => x.id === openSlot);
        return s ? <SlotDialog slot={s} rides={(rides.data ?? []).filter((o) => o.slotId === s.id && o.status !== OCCURRENCE_STATUS.CANCELLED)} onClose={() => setOpenSlot(null)} onChanged={reload} /> : null;
      })()}
      {openRide && <ClassDialog occ={openRide} onClose={() => setOpenRide(null)} onChanged={reload} />}
    </Card>
  );
}
