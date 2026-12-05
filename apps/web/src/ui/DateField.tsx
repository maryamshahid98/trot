import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyEvent } from 'react';
import { createPortal } from 'react-dom';
import { locale, tr } from '../i18n';
import { todayLocal } from '../lib/format';

type Kind = 'date' | 'time' | 'datetime-local';
interface Place { left: number; top?: number; bottom?: number; maxHeight: number }

const CAL = 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18M8 3v4M16 3v4';
const CLOCK = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2';
const PREV = 'M15 6l-6 6 6 6';
const NEXT = 'M9 6l6 6-6 6';
const Glyph = ({ d, size = 18 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

const loc = () => (locale === 'ar' ? 'ar' : 'en-GB');
const pad = (n: number) => String(n).padStart(2, '0');
const key = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const parse = (s: string): { y: number; m: number; d: number } | null => {
  const x = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return x ? { y: Number(x[1]), m: Number(x[2]) - 1, d: Number(x[3]) } : null;
};
const daysIn = (y: number, m: number) => new Date(y, m + 1, 0).getDate();
const monthName = (m: number, style: 'long' | 'short' = 'long') => new Date(2024, m, 1).toLocaleString(loc(), { month: style });
const weekdays = () => Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleString(loc(), { weekday: 'short' }));

/** What the box shows: a date as "Wed, 2 Dec 2026", a time as "09:45", both together for a date and time. */
function shown(type: Kind, value: string): string {
  if (!value) return '';
  const p = parse(value);
  const time = type === 'time' ? value : value.slice(11, 16);
  const date = p ? new Date(p.y, p.m, p.d).toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';
  return type === 'time' ? time : type === 'date' ? date : `${date}${time ? `, ${time}` : ''}`;
}

/**
 * The app's date and time box. It is used like a plain <input type="date|time|datetime-local"> (value as text, onChange(e.target.value),
 * min and max as dates), but the picker is ours: a calendar with a quick way to a month or a year (for a date of birth), and a time list.
 */
export function DateField({ type = 'date', value, onChange, min, max, id, className, disabled, required, 'aria-label': ariaLabel }: {
  type?: Kind; value: string; onChange: (e: { target: { value: string } }) => void; min?: string; max?: string;
  id?: string; className?: string; disabled?: boolean; required?: boolean; 'aria-label'?: string;
}) {
  const hasDate = type !== 'time';
  const hasTime = type !== 'date';
  const datePart = hasDate ? value.slice(0, 10) : '';
  const timePart = type === 'time' ? value.slice(0, 5) : value.slice(11, 16);
  const picked = parse(datePart);
  const today = parse(todayLocal())!;
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const [view, setView] = useState<'days' | 'months' | 'years'>('days');
  const [cursor, setCursor] = useState<{ y: number; m: number }>({ y: (picked ?? today).y, m: (picked ?? today).m });
  const [yearFrom, setYearFrom] = useState(0);
  const [focusDay, setFocusDay] = useState(1);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const uid = useId();
  const lo = min?.slice(0, 10);
  const hi = max?.slice(0, 10);
  const blocked = (k: string) => (!!lo && k < lo) || (!!hi && k > hi);

  const show = () => {
    const el = button.current;
    if (!el || disabled) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const wanted = 430;
    const up = below < wanted && above > below;
    const base = picked ?? today;
    setCursor({ y: base.y, m: base.m });
    setFocusDay(base.d);
    setView('days');
    setPlace({ left: Math.max(8, Math.min(r.left, window.innerWidth - (hasDate && hasTime ? 630 : hasDate ? 340 : 310))), ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }), maxHeight: Math.max(280, up ? above : below) });
    setOpen(true);
  };
  const close = () => setOpen(false);
  const emit = (date: string, time: string) => onChange({ target: { value: type === 'time' ? time : type === 'date' ? date : `${date}T${time}` } });

  useEffect(() => {
    if (!open) return undefined;
    const outside = (e: MouseEvent) => { const t = e.target as Node; if (!button.current?.contains(t) && !panel.current?.contains(t)) close(); };
    const away = (e: Event) => { if (!panel.current?.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', outside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', away, true);
    return () => { document.removeEventListener('mousedown', outside); window.removeEventListener('resize', close); window.removeEventListener('scroll', away, true); };
  }, [open]);
  useEffect(() => { if (open && view === 'days') panel.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]:not(.out)`)?.focus({ preventScroll: true }); }, [open, view, focusDay, cursor]);
  // A time box has no calendar day to take the keyboard, so the chosen (or first) hour does.
  useEffect(() => { if (open && !hasDate) (panel.current?.querySelector<HTMLButtonElement>('.dp-t.on') ?? panel.current?.querySelector<HTMLButtonElement>('.dp-t'))?.focus({ preventScroll: true }); }, [open, hasDate]);

  // The picker is shown whole: below the box, else above it, else moved up the screen over the box. It never scrolls inside.
  useLayoutEffect(() => {
    const el = panel.current;
    const r = button.current?.getBoundingClientRect();
    if (!open || !el || !r) return;
    el.style.maxHeight = `${window.innerHeight - 16}px`;
    const h = el.offsetHeight;
    const top = r.bottom + 6 + h <= window.innerHeight - 8 ? r.bottom + 6 : r.top - 6 - h >= 8 ? r.top - 6 - h : Math.max(8, window.innerHeight - 8 - h);
    el.style.top = `${top}px`;
    el.style.bottom = 'auto';
  });

  const shiftMonth = (n: number) => setCursor(({ y, m }) => { const t = new Date(y, m + n, 1); return { y: t.getFullYear(), m: t.getMonth() }; });
  const pickCell = (c: { d: number; y: number; m: number }) => {
    const k = key(c.y, c.m, c.d);
    if (blocked(k)) return;
    emit(k, timePart || '09:00');
    if (type === 'date') { close(); button.current?.focus(); }
  };
  const pickTime = (h: number, mi: number) => emit(datePart || todayLocal(), `${pad(h)}:${pad(mi)}`);
  const onKey = (e: ReactKeyEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); button.current?.focus(); return; }
    if (view !== 'days' || !hasDate) return;
    const delta: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in delta) {
      e.preventDefault();
      const t = new Date(cursor.y, cursor.m, focusDay + delta[e.key]!);
      setCursor({ y: t.getFullYear(), m: t.getMonth() });
      setFocusDay(t.getDate());
    } else if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      shiftMonth(e.key === 'PageDown' ? 1 : -1);
    }
  };

  const first = (new Date(cursor.y, cursor.m, 1).getDay() + 6) % 7; // the week starts on Monday
  const cells: { d: number; out: boolean; y: number; m: number }[] = [];
  const prevDays = daysIn(cursor.y, cursor.m - 1 < 0 ? 11 : cursor.m - 1);
  const py = cursor.m === 0 ? cursor.y - 1 : cursor.y;
  const pm = cursor.m === 0 ? 11 : cursor.m - 1;
  for (let i = first - 1; i >= 0; i--) cells.push({ d: prevDays - i, out: true, y: py, m: pm });
  for (let d = 1; d <= daysIn(cursor.y, cursor.m); d++) cells.push({ d, out: false, y: cursor.y, m: cursor.m });
  const ny = cursor.m === 11 ? cursor.y + 1 : cursor.y;
  const nm = cursor.m === 11 ? 0 : cursor.m + 1;
  for (let d = 1; cells.length % 7 !== 0; d++) cells.push({ d, out: true, y: ny, m: nm });
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const minutes = Array.from({ length: 12 }, (_, i) => i * 5);
  const curH = timePart ? Number(timePart.slice(0, 2)) : -1;
  const curM = timePart ? Number(timePart.slice(3, 5)) : -1;
  const placeholder = type === 'time' ? 'Pick a time' : type === 'date' ? 'Pick a date' : 'Pick a date and time';
  const text = shown(type, value);

  return (
    <>
      <button ref={button} type="button" id={id} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? uid : undefined} aria-label={ariaLabel} disabled={disabled}
        className={`sel-btn dt-btn${className ? ` ${className}` : ''}${text ? '' : ' ph'}`} onClick={() => (open ? close() : show())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); show(); } }}>
        <span className="sel-v">{text || tr(placeholder)}</span>
        <Glyph d={type === 'time' ? CLOCK : CAL} />
      </button>
      {open && place && createPortal(
        <div ref={panel} id={uid} role="dialog" aria-label={tr(placeholder)} className="dp" onKeyDown={onKey} style={{ left: place.left, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}>
          <div className="dp-body">
            {hasDate && (
              <div className="dp-cal">
                <div className="dp-head">
                  <button type="button" className="dp-nav" aria-label={tr('Previous month')} onClick={() => (view === 'years' ? setYearFrom(yearFrom - 12) : view === 'months' ? setCursor({ ...cursor, y: cursor.y - 1 }) : shiftMonth(-1))}><Glyph d={PREV} /></button>
                  <button type="button" className="dp-title" onClick={() => { if (view === 'days') setView('months'); else if (view === 'months') { setYearFrom(cursor.y - 5); setView('years'); } else setView('days'); }}>
                    {view === 'years' ? `${yearFrom} – ${yearFrom + 11}` : view === 'months' ? cursor.y : `${monthName(cursor.m)} ${cursor.y}`}
                  </button>
                  <button type="button" className="dp-nav" aria-label={tr('Next month')} onClick={() => (view === 'years' ? setYearFrom(yearFrom + 12) : view === 'months' ? setCursor({ ...cursor, y: cursor.y + 1 }) : shiftMonth(1))}><Glyph d={NEXT} /></button>
                </div>
                {view === 'years' && (
                  <div className="dp-cells">{Array.from({ length: 12 }, (_, i) => yearFrom + i).map((y) => (
                    <button key={y} type="button" className={`dp-cell${y === cursor.y ? ' sel' : ''}`} onClick={() => { setCursor({ ...cursor, y }); setView('months'); }}>{y}</button>
                  ))}</div>
                )}
                {view === 'months' && (
                  <div className="dp-cells">{Array.from({ length: 12 }, (_, i) => i).map((mo) => (
                    <button key={mo} type="button" className={`dp-cell${mo === cursor.m ? ' sel' : ''}`} onClick={() => { setCursor({ ...cursor, m: mo }); setFocusDay(1); setView('days'); }}>{monthName(mo, 'short')}</button>
                  ))}</div>
                )}
                {view === 'days' && (
                  <>
                    <div className="dp-grid dp-wd">{weekdays().map((w) => <span key={w}>{w.slice(0, 2)}</span>)}</div>
                    <div className="dp-grid">
                      {cells.map((c) => {
                        const k = key(c.y, c.m, c.d);
                        const sel = picked && picked.y === c.y && picked.m === c.m && picked.d === c.d;
                        const isToday = today.y === c.y && today.m === c.m && today.d === c.d;
                        return (
                          <button key={k} type="button" data-day={c.d} tabIndex={!c.out && c.d === focusDay ? 0 : -1} disabled={blocked(k)}
                            className={`dp-day${c.out ? ' out' : ''}${sel ? ' sel' : ''}${isToday ? ' today' : ''}`} aria-pressed={sel || undefined}
                            onClick={() => { if (c.out) { setCursor({ y: c.y, m: c.m }); setFocusDay(c.d); } pickCell(c); }}>
                            {c.d}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
            {hasTime && (
              <div className="dp-time" aria-label={tr('Time')}>
                <div className="dp-now" aria-live="polite">{curH < 0 ? '--' : pad(curH)}<span>:</span>{curM < 0 ? '--' : pad(curM)}</div>
                <div className="dp-label">{tr('Hour')}</div>
                <div className="dp-times" role="listbox" aria-label={tr('Hour')}>
                  {hours.map((h) => <button key={h} type="button" role="option" aria-selected={h === curH} className={`dp-t${h === curH ? ' on' : ''}`} onClick={() => pickTime(h, curM < 0 ? 0 : curM)}>{pad(h)}</button>)}
                </div>
                <div className="dp-label">{tr('Minutes')}</div>
                <div className="dp-times" role="listbox" aria-label={tr('Minutes')}>
                  {minutes.map((mi) => <button key={mi} type="button" role="option" aria-selected={mi === curM} className={`dp-t${mi === curM ? ' on' : ''}`} onClick={() => pickTime(curH < 0 ? 9 : curH, mi)}>{pad(mi)}</button>)}
                </div>
              </div>
            )}
          </div>
          <div className="dp-foot">
            {hasDate && <button type="button" className="btn2 small" onClick={() => { const t = todayLocal(); if (!blocked(t)) { emit(t, timePart || '09:00'); if (type === 'date') close(); } else setCursor({ y: today.y, m: today.m }); }}>{tr('Today')}</button>}
            {!required && value && <button type="button" className="btn2 small" onClick={() => { onChange({ target: { value: '' } }); close(); }}>{tr('Clear')}</button>}
            {hasTime && <button type="button" className="btn2 small primary" onClick={() => { close(); button.current?.focus(); }}>{tr('Done')}</button>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );

}
