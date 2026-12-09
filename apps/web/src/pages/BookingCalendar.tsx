import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ROLE } from '../constants';
import { tr } from '../i18n';
import { dayStartIso, fmtDate, fmtTime, todayLocal } from '../lib/format';
import type { Slot } from '../lib/types';
import { qs, useQuery } from '../lib/useApi';
import { Btn, Load } from '../ui/kit';

/** From this many free times a day is shown as having plenty. */
const PLENTY = 4;
const HEADS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const monthStart = (offset: number) => {
  const [y, m] = todayLocal().split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 + offset, 1));
};
const dayText = (d: Date) => d.toISOString().slice(0, 10);
/** How many months after this one a date is. */
export const monthsFromNow = (date: string) => {
  const now = todayLocal();
  return (Number(date.slice(0, 4)) - Number(now.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(now.slice(5, 7));
};

type Free = Slot & { date: string };
/** What a date shows: a small figure under it, and whether it can be chosen. */
export interface DayInfo { badge?: ReactNode; tone?: 'many' | 'few'; disabled?: boolean; on?: boolean; marked?: boolean; still?: boolean; label: string }

/** Two months side by side, with arrows to go further. */
export function Months({ offset, onOffset, info, onPick, lastDay }: { offset: number; onOffset: (n: number) => void; info: (date: string) => DayInfo; onPick?: (date: string) => void; lastDay?: string | null }) {
  // With no last day chosen, the calendar goes on for as long as it is asked.
  const lastMonth = lastDay ? monthsFromNow(lastDay) : Infinity;
  return (
    <div className="bcal-months">
      {[monthStart(offset), monthStart(offset + 1)].map((m, i) => {
        const days = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).getUTCDate();
        return (
          <div key={dayText(m)} className="bcal-month">
            <div className="bcal-head">
              {i === 0 ? <Btn small label="Previous month" disabled={offset <= 0} onClick={() => onOffset(offset - 1)}>‹</Btn> : <span />}
              <b>{m.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</b>
              {i === 1 ? <Btn small label="Next month" disabled={offset + 1 >= lastMonth} onClick={() => onOffset(offset + 1)}>›</Btn> : <span />}
            </div>
            <div className="bcal-grid">
              {HEADS.map((h) => <span key={h} className="bcal-dow">{tr(h)}</span>)}
              {Array.from({ length: (m.getUTCDay() + 6) % 7 }, (_, x) => <span key={`gap${x}`} />)}
              {Array.from({ length: days }, (_, x) => {
                const date = dayText(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), x + 1)));
                const d = info(date);
                return (
                  <button key={date} type="button" className={`bcal-day${d.on ? ' on' : ''}${d.marked ? ' has' : ''}${d.still ? ' still' : ''}`} disabled={d.disabled} onClick={() => onPick?.(date)} aria-label={d.label} aria-pressed={d.on}>
                    <span>{x + 1}</span>
                    {d.badge !== undefined && <b className={d.tone ?? 'many'}>{d.badge}</b>}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface Ask { branchId: string; rideTypeId: string; riderId: string; hide?: string | null }
const times = (q: Ask, from: string, to: string) => `/availability${qs({ branchId: q.branchId, rideTypeId: q.rideTypeId, riderId: q.riderId, from, to })}`;

/** The calendar that drops down from the date field: how many times are free on each date (green: several, orange: a few). */
function Dropdown({ ask, day, picked, onPick, ahead }: { ask: Ask; day: string | null; picked: Free[]; onPick: (date: string) => void; ahead?: string | null }) {
  const { user } = useAuth();
  const [offset, setOffset] = useState(() => Math.max(0, day ? monthsFromNow(day) : 0));
  const from = offset === 0 ? todayLocal() : dayText(monthStart(offset));
  const to = dayText(new Date(monthStart(offset + 2).getTime() - 86_400_000));
  const q = useQuery<{ times: Free[]; lastDay?: string | null }>(times(ask, from, to));
  const count = new Map<string, number>();
  for (const t of q.data?.times ?? []) if (t.id !== ask.hide) count.set(t.date, (count.get(t.date) ?? 0) + 1);
  // The calendar opens low in a window, under its buttons: bring it into view once it knows what it has to say.
  const box = useRef<HTMLDivElement>(null);
  const ready = !!q.data;
  useEffect(() => { if (ready) box.current?.scrollIntoView({ block: 'nearest' }); }, [ready]);
  return (
    <div ref={box} className="bcal-drop" role="group" aria-label={tr('Calendar')}>
      <Load q={q}>{(d) => (d.times.length
        ? <p className="sub">{tr('The figure is the number of free slots: green for several, orange for a few.')}</p>
        : <div className="note">{user?.role === ROLE.CUSTOMER ? tr('No times are free in these months. Please try other months, or contact the club.') : tr('No times are free in these months. Check that a horse, a coach and opening hours are set up for this ride.')}</div>)}</Load>
      <Months offset={offset} onOffset={setOffset} onPick={onPick} lastDay={q.data?.lastDay ?? ahead} info={(date) => {
        const n = count.get(date) ?? 0;
        return {
          badge: n || undefined, tone: n >= PLENTY ? 'many' : 'few', disabled: !n, on: day === date, marked: picked.some((s) => s.date === date),
          label: `${fmtDate(dayStartIso(date))}: ${n} ${n === 1 ? 'free time' : 'free times'}`,
        };
      }} />
    </div>
  );
}

/**
 * The date field of a booking: it drops down a two-month calendar, and the free slots of the chosen date are listed under it.
 * Slots ticked on other dates stay chosen. The server works the free slots out from opening times, capacity, coaches and horses.
 */
export function DateSlots({ branchId, rideTypeId, riderId, picked, full, onToggle, hide }: Ask & { picked: Slot[]; full: boolean; onToggle: (s: Slot) => void }) {
  const id = useId();
  const ask = { branchId, rideTypeId, riderId, hide };
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const q = useQuery<{ times: Free[] }>(day ? times(ask, day, day) : null);
  // Asked at once, so a rider no arena of this ride takes is told before choosing a date.
  const now = useQuery<{ reason?: string | null; lastDay?: string | null }>(times(ask, todayLocal(), todayLocal()));
  if (now.data?.reason) return <div className="note" role="alert">{now.data.reason}</div>;
  return (
    // Escape shuts the calendar first, not the whole window.
    <div className="bcal" onKeyDown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } }}>
      <div className="field">
        <label htmlFor={id}>{tr('Date')} *</label>
        <button id={id} type="button" className="sel-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span className="sel-v">{day ? fmtDate(dayStartIso(day)) : tr('Choose a date')}</span>
          <span aria-hidden="true">📅</span>
        </button>
      </div>
      {open && <Dropdown ask={ask} day={day} picked={picked as Free[]} ahead={now.data?.lastDay} onPick={(d) => { setDay(d); setOpen(false); }} />}
      {day && !open && (
        <Load q={q}>{(d) => {
          const list = d.times.filter((t) => t.id !== hide);
          return (
            <div className="bcal-times" role="group" aria-label={tr('Available slots')}>
              <b>{tr('Available slots')}</b>
              {!list.length && <span className="sub">{tr('No free slot on this date.')}</span>}
              {list.map((t) => {
                const on = picked.some((s) => s.id === t.id);
                return (
                  <label key={t.id} className="check bcal-time">
                    <input type="checkbox" checked={on} disabled={!on && full} onChange={() => onToggle(t)} />
                    <span><b>{fmtTime(t.startsAt)}–{fmtTime(t.endsAt)}</b></span>
                  </label>
                );
              })}
            </div>
          );
        }}</Load>
      )}
    </div>
  );
}
