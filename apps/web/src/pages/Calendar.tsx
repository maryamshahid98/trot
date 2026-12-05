import { tr } from '../i18n';
import { Fragment, useState } from 'react';
import { OCCURRENCE_STATUS } from '../constants';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, todayLocal, weekStart } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence, Slot } from '../lib/types';
import { Btn, Load, PageHead, Tabs } from '../ui/kit';
import { ClassDialog } from './ClassDialog';
import { Reviews } from './Reviews';
import { SlotDialog } from './SlotDialog';

type View = 'week' | 'day' | 'arena' | 'coach';
interface Column { key: string; head: string; today: boolean; mine: (t: Tile) => boolean }
/** One tile on the grid: an open slot with whatever is booked in it, or a ride scheduled on its own. */
type Tile = { key: string; startsAt: string; arenaName: string; coachName: string } & ({ slot: Slot; rides: Occurrence[] } | { slot?: undefined; ride: Occurrence });

const hourOf = (t: Tile): number => Number(fmtTime(t.startsAt).slice(0, 2));
const free = (o: Occurrence): number => (o.places ?? o.capacity) - o.booked;

/** The slots as a grid: the days (or the arenas, or the coaches) across the top, the hours down the side, a coloured tile for each slot. */
export function Calendar() {
  const { branchId, branch } = useBranch();
  const [view, setView] = useState<View>('week');
  const [start, setStart] = useState(() => weekStart(todayLocal()));
  const [day, setDay] = useState(() => todayLocal());
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [openRide, setOpenRide] = useState<Occurrence | null>(null);
  const today = todayLocal();
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const from = view === 'week' ? start : day;
  const to = view === 'week' ? addDays(start, 6) : day;
  const period = qs({ branchId, from: dayStartIso(from), to: dayEndIso(to) });
  const slots = useQuery<{ slots: Slot[] }>(branchId ? `/slots${period}` : null);
  const rides = useQuery<Occurrence[]>(branchId ? `/schedule${period}&kind=ride` : null);
  const onDay = (d: string, t: Tile) => dayStartIso(d) <= new Date(t.startsAt).toISOString() && new Date(t.startsAt).toISOString() < dayEndIso(d);
  const reload = () => { slots.reload(); rides.reload(); };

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
      ...open.filter((s) => s.booked > 0).map((s): Tile => ({ key: s.id, startsAt: s.startsAt, arenaName: s.arenaName, coachName: s.coachName, slot: s, rides: list.filter((o) => o.slotId === s.id && o.status !== OCCURRENCE_STATUS.CANCELLED) })),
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
        </div>
        <Load q={slots}>{(s) => (
          <Load q={rides}>{(events) => {
            const tiles = tilesFrom(s.slots, events ?? []);
            const cols = columnsFor(tiles);
            if (!tiles.length) return <div className="empty">{tr('Nothing is booked in this time. Book a rider from Riders, and the booking shows here.')}</div>;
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
    </>
  );
}
