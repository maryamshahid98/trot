import { Select } from '../ui/Select';
import { tr } from '../i18n';
import { Fragment, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, todayLocal, weekStart } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { Btn, Load, PageHead, Tabs } from '../ui/kit';
import { ClassDialog } from './ClassDialog';
import { GenerateSessionsDialog } from './GenerateSessions';

type View = 'week' | 'day' | 'arena' | 'coach';
interface Column { key: string; head: string; today: boolean; mine: (o: Occurrence) => boolean }

const hourOf = (o: Occurrence): number => Number(fmtTime(o.startsAt).slice(0, 2));
const free = (o: Occurrence): number => (o.places ?? o.capacity) - o.booked;

/** The schedule as a grid: the days (or the arenas, or the coaches) across the top, the hours down the side, a coloured tile for each class or ride. */
export function Calendar() {
  const { can } = useAuth();
  const { branchId, branch } = useBranch();
  const [view, setView] = useState<View>('week');
  const [start, setStart] = useState(() => weekStart(todayLocal()));
  const [day, setDay] = useState(() => todayLocal());
  const [kind, setKind] = useState<'' | 'class' | 'ride'>('');
  const [open, setOpen] = useState<Occurrence | null>(null);
  const [form, setForm] = useState<'generate' | null>(null);
  const today = todayLocal();
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const from = view === 'week' ? start : day;
  const to = view === 'week' ? addDays(start, 6) : day;
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(from), to: dayEndIso(to), kind })}` : null);
  const onDay = (d: string, o: Occurrence) => dayStartIso(d) <= new Date(o.startsAt).toISOString() && new Date(o.startsAt).toISOString() < dayEndIso(d);

  const pick = (next: View) => {
    if (next !== 'week' && view === 'week') setDay(weekDays.includes(today) ? today : start);
    if (next === 'week' && view !== 'week') setStart(weekStart(day));
    setView(next);
  };
  const step = (n: number) => (view === 'week' ? setStart(addDays(start, 7 * n)) : setDay(addDays(day, n)));
  const goToday = () => { setStart(weekStart(today)); setDay(today); };

  const columnsFor = (events: Occurrence[]): Column[] => {
    if (view === 'week') return weekDays.map((d) => ({ key: d, head: fmtDay(dayStartIso(d)), today: d === today, mine: (o) => onDay(d, o) }));
    if (view === 'day') return [{ key: day, head: fmtDay(dayStartIso(day)), today: day === today, mine: () => true }];
    const names = [...new Set(events.map((o) => (view === 'arena' ? o.arenaName : o.coachName)))].sort((a, b) => a.localeCompare(b));
    return names.map((n) => ({ key: n, head: n, today: false, mine: (o) => (view === 'arena' ? o.arenaName : o.coachName) === n }));
  };

  return (
    <>
      <PageHead title="Calendar" sub={`${branch?.name ?? ''} · ${view === 'week' ? `${tr('week of')} ${fmtDay(dayStartIso(start))}` : fmtDay(dayStartIso(day))}`} actions={
        <>
          <Tabs tabs={[{ id: 'week', label: 'Week' }, { id: 'day', label: 'Day' }, { id: 'arena', label: 'By arena' }, { id: 'coach', label: 'By coach' }]} value={view} onChange={pick} />
          {can('POST /schedule/generate') && <Btn kind="primary" onClick={() => setForm('generate')}>Create classes and rides</Btn>}
        </>
      } />
      <div className="page">
        <div className="actions">
          <Btn small onClick={() => step(-1)}>‹ {tr(view === 'week' ? 'Week' : 'Day')}</Btn>
          <Btn small onClick={goToday}>Today</Btn>
          <Btn small onClick={() => step(1)}>{tr(view === 'week' ? 'Week' : 'Day')} ›</Btn>
          <Select className="chip" aria-label="Show" value={kind} onChange={(e) => setKind(e.target.value as '' | 'class' | 'ride')}><option value="">Classes and rides</option><option value="class">Classes only</option><option value="ride">Rides only</option></Select>
        </div>
        <Load q={q}>{(events) => {
          const list = events ?? [];
          const cols = columnsFor(list);
          if (!list.length) return <div className="empty">{tr('Nothing is scheduled for this time. Use "Create classes and rides" to add some.')}</div>;
          const hours = list.map(hourOf);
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
                        const here = list.filter((o) => hourOf(o) === h && c.mine(o)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
                        return (
                          <div key={c.key} className={`slot${here.length ? ' has' : ''}`}>
                            {here.map((o) => (
                              <button key={o.id} className={`ev ev-${o.format}${o.rideTypeId ? ' ride' : ''} ${o.status}`} onClick={() => setOpen(o)}>
                                <span className="ev-time">{fmtTime(o.startsAt)}</span>
                                <span className={`ev-free${free(o) <= 0 ? ' full' : ''}`}>{free(o) <= 0 ? tr('Full') : `${free(o)} ${tr('free')}`}</span>
                                <b className="ev-title">{o.title}{o.seriesId ? <span className="repeat-mark" role="img" aria-label="repeats" title="Part of a repeating series"> ↻</span> : null}</b>
                                <span className="ev-meta">{view === 'arena' ? o.coachName : view === 'coach' ? o.arenaName : `${o.arenaName} · ${o.coachName}`}{o.status !== 'published' ? ` · ${label(o.status)}` : ''}</span>
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </Fragment>
                  ))}
                </div>
              </div>
            </div>
          );
        }}</Load>
      </div>
      {open && <ClassDialog occ={open} onClose={() => setOpen(null)} onChanged={q.reload} />}
      {form === 'generate' && <GenerateSessionsDialog onClose={() => setForm(null)} onDone={() => { setForm(null); q.reload(); }} />}
    </>
  );
}
