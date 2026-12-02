import { DateField } from '../ui/DateField';
import { Select } from '../ui/Select';
import { horseLine, useRiderHorses } from '../lib/riderHorses';
import { useState } from 'react';
import { get, post } from '../api/client';
import { LEVELS } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtTime, isoToLocalInput, label, places, todayLocal, zonedToIso } from '../lib/format';
import type { Arena, ClassType, Occurrence, RideType } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Modal } from '../ui/kit';
import { useStaff } from '../ui/pickers';
import type { SessionPackage } from './BookSessions';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_TIME = '17:00';
/** The schedule is read this many days at a time. */
const PAGE_DAYS = 31;
/** How far ahead a plan may reach, so skipped dates can be made up later. */
const HORIZON_DAYS = 186;
/** The server books at most this many dates in one go. */
const AT_ONCE = 12;
const CREATE = 'create';
const SKIP = 'skip';

interface Row { date: string; time: string; exact: Occurrence | undefined; full: boolean; others: Occurrence[]; canCreate: boolean }
interface Line { when: string; text: string; ok: boolean }

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const localDay = (iso: string) => isoToLocalInput(iso).slice(0, 10);
const localTime = (iso: string) => isoToLocalInput(iso).slice(11, 16);
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/**
 * The customer says which days and times suit them; the matching weekly dates are shown, each with what can be done where
 * there is no class at that time, and booked together from the package once the customer agrees.
 */
export function PlanBooking({ rider, pkg, onClose, onDone }: { rider: { id: string; fullName: string; level: string }; pkg: SessionPackage; onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const arenas = useQuery<{ arenas: Arena[] }>(branchId ? `/arenas${qs({ branchId })}` : null);
  const classes = useQuery<{ classTypes: ClassType[] }>(branchId ? `/class-types${qs({ branchId })}` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId, includeInactive: 'false' })}` : null);
  const coaches = useStaff('coach');
  const [openedAt] = useState(() => Date.now());
  const [start, setStart] = useState(todayLocal());
  const [count, setCount] = useState(String(pkg.balance));
  const [times, setTimes] = useState<Record<number, string>>({});
  const [typeId, setType] = useState('');
  const [arenaId, setArena] = useState('');
  const [coachId, setCoach] = useState('');
  const [sessions, setSessions] = useState<Occurrence[] | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const level = (l: string) => (LEVELS as readonly string[]).indexOf(l);
  const wanted = Math.min(Math.max(0, Number(count || 0)), pkg.balance);
  const days = Object.keys(times).map(Number).sort();
  // Types this package pays for, at the rider's level, and the places where each may be run.
  const types = [
    ...(classes.data?.classTypes ?? []).filter((t) => t.active && pkg.classFormats.includes(t.format) && level(t.minLevel) <= level(rider.level)).map((t) => ({ id: t.id, kind: 'class' as const, name: t.name, level: t.minLevel, minutes: t.durationMinutes, usual: null as string | null })),
    ...(rides.data?.rideTypes ?? []).filter((t) => t.active && pkg.rideTypeIds.includes(t.id)).map((t) => ({ id: t.id, kind: 'ride' as const, name: t.name, level: t.minLevel, minutes: t.durationMinutes, usual: t.anyArena ? null : t.arenaId })),
  ];
  const type = types.find((t) => t.id === typeId);
  const placesFor = (arenas.data?.arenas ?? []).filter((a) => !type || ((!type.usual || type.usual === a.id) && a.supportedLevels.includes(type.level)));
  const arena = placesFor.find((a) => a.id === arenaId);
  const canMake = !!type && !!arena && !!(arena.coachId ?? coachId);
  const covered = (o: Occurrence) => (o.rideTypeId ? pkg.rideTypeIds.includes(o.rideTypeId) : pkg.classFormats.includes(o.format)) && level(o.minLevel) <= level(rider.level);
  const free = (o: Occurrence) => (o.places ?? o.capacity) - o.booked;

  /** One row for each preferred date, until enough of them are not skipped. */
  const rows: Row[] = [];
  const picks: string[] = [];
  if (sessions) {
    let chosen = 0;
    for (let i = 0; i < HORIZON_DAYS && chosen < wanted; i++) {
      const date = addDays(start, i);
      const time = times[weekdayOf(date)];
      if (!time || Date.parse(zonedToIso(`${date}T${time}`)) <= openedAt) continue;
      const day = sessions.filter((o) => o.status === 'published' && covered(o) && localDay(o.startsAt) === date && Date.parse(o.startsAt) > openedAt);
      const atTime = day.filter((o) => localTime(o.startsAt) === time);
      const exact = atTime.find((o) => free(o) > 0);
      const others = day.filter((o) => free(o) > 0 && o.id !== exact?.id).sort((a, b) => Math.abs(minutes(localTime(a.startsAt)) - minutes(time)) - Math.abs(minutes(localTime(b.startsAt)) - minutes(time)));
      // A new class needs the arena open and neither the arena nor its coach busy at that time.
      const startsMs = Date.parse(zonedToIso(`${date}T${time}`));
      const length = type?.minutes ?? 0;
      const endsMs = startsMs + length * 60_000;
      const coach = arena?.coachId ?? coachId;
      const inHours = !!arena && (!arena.opensAt || !arena.closesAt || (time >= arena.opensAt && minutes(time) + length <= minutes(arena.closesAt)));
      const clash = sessions.some((o) => o.status !== 'cancelled' && Date.parse(o.startsAt) < endsMs && startsMs < Date.parse(o.endsAt) && ((!arena?.sharedUse && o.arenaId === arena?.id) || o.coachId === coach));
      const row: Row = { date, time, exact, full: !exact && atTime.length > 0, others, canCreate: !exact && canMake && inHours && !clash };
      const options = [...(exact ? [exact.id] : []), ...(row.canCreate ? [CREATE] : []), ...others.map((o) => o.id), SKIP];
      const pick = choices[date] && options.includes(choices[date]!) ? choices[date]! : options[0]!;
      rows.push(row);
      picks.push(pick);
      if (pick !== SKIP) chosen += 1;
    }
  }
  const toBook = picks.filter((p) => p !== SKIP).length;
  const horses = useRiderHorses(rider.id, rows.flatMap((r) => [...(r.exact ? [r.exact.id] : []), ...r.others.map((o) => o.id)]));

  async function find() {
    setBusy(tr('Looking…'));
    setError(null);
    setChoices({});
    try {
      const weeks = Math.ceil(wanted / Math.max(1, days.length)) + 8; // room for skipped weeks
      const span = Math.min(HORIZON_DAYS, weeks * 7);
      const all: Occurrence[] = [];
      for (let i = 0; i < span; i += PAGE_DAYS) {
        all.push(...(await get<Occurrence[]>(`/schedule${qs({ branchId, from: dayStartIso(addDays(start, i)), to: dayEndIso(addDays(start, i + PAGE_DAYS - 1)) })}`)));
      }
      setSessions([...new Map(all.map((o) => [o.id, o])).values()]);
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(''); }
  }

  async function confirm() {
    setError(null);
    const done: Line[] = [];
    const ids: { id: string; when: string }[] = [];
    for (const [i, row] of rows.entries()) {
      const pick = picks[i]!;
      if (pick === SKIP) continue;
      setBusy(`${tr('Preparing')} ${ids.length + 1} / ${toBook}`);
      if (pick !== CREATE) {
        const o = sessions!.find((s) => s.id === pick)!;
        ids.push({ id: o.id, when: `${fmtDate(o.startsAt)} ${fmtTime(o.startsAt)} · ${o.title}` });
        continue;
      }
      const when = `${fmtDate(dayStartIso(row.date))} ${row.time} · ${type!.name}`;
      try {
        const made = await post<{ id: string }>('/schedule/session', { branchId, arenaId, kind: type!.kind, typeId, startsAt: zonedToIso(`${row.date}T${row.time}`), ...(arena!.coachId ? {} : { coachId }) });
        ids.push({ id: made.id, when });
      } catch (e) { done.push({ when, text: `${tr('The class could not be created')}: ${errorText(e)}`, ok: false }); }
    }
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const batch = ids.slice(i, i + AT_ONCE);
      setBusy(tr('Booking…'));
      try {
        const r = await post<{ results: { occurrenceId: string; status: string; message?: string; problems?: { message?: string }[] }[] }>('/bookings/series', { occurrenceIds: batch.map((x) => x.id), riderId: rider.id, payWith: 'package', packageId: pkg.id });
        for (const x of r.results) {
          const why = x.problems?.map((p) => p.message).filter(Boolean).join(' ') || x.message || '';
          done.push({ when: batch.find((y) => y.id === x.occurrenceId)!.when, text: x.status === 'failed' ? `${tr('not booked')}. ${why}` : label(x.status), ok: x.status !== 'failed' });
        }
      } catch (e) { done.push(...batch.map((x) => ({ when: x.when, text: errorText(e), ok: false }))); }
    }
    setBusy('');
    setLines(done);
  }

  /** Any change to the preference makes the dates shown out of date. */
  const reset = () => { setSessions(null); setError(null); };
  const close = () => (lines ? onDone() : onClose());

  return (
    <Modal title={`${tr('Weekly plan')}: ${rider.fullName}`} onClose={close} wide>
      <div className="form">
        {lines ? <>
          <div className="note" role="status"><b>{lines.filter((l) => l.ok).length}</b> {tr('booked')}, <b>{lines.filter((l) => !l.ok).length}</b> {tr('not booked')}
            {lines.map((l) => <div key={`${l.when}${l.text}`}><b>{l.when}</b>: {l.text}</div>)}
          </div>
          <div className="form-actions"><Btn kind="primary" onClick={close}>Done</Btn></div>
        </> : <>
          <p className="sub">{pkg.name} · {pkg.balance} {tr('left')}. {tr('Ask the customer which days and times suit them.')}</p>
          <div className="field">
            <label>{tr('Preferred days and time')} *</label>
            {WEEKDAYS.map((name, i) => (
              <div className="actions" key={name}>
                <label className="check" style={{ minWidth: 140 }}>
                  <input type="checkbox" checked={times[i] !== undefined} onChange={() => { setTimes((t) => { const next = { ...t }; if (next[i] === undefined) next[i] = DEFAULT_TIME; else delete next[i]; return next; }); reset(); }} />
                  {tr(name)}
                </label>
                {times[i] !== undefined && <DateField type="time" aria-label={`${name} time`} value={times[i]} onChange={(e) => { setTimes((t) => ({ ...t, [i]: e.target.value })); reset(); }} />}
              </div>
            ))}
          </div>
          <div className="field"><label htmlFor="p-start">{tr('Start from')}</label><DateField id="p-start" type="date" min={todayLocal()} value={start} onChange={(e) => { setStart(e.target.value); reset(); }} /></div>
          <div className="field"><label htmlFor="p-count">{tr('Number of sessions')}</label><input id="p-count" type="number" min={1} max={pkg.balance} value={count} onChange={(e) => { setCount(e.target.value); reset(); }} /></div>
          <div className="field">
            <label htmlFor="p-type">{tr('If there is no class at that time, create this')}</label>
            <Select id="p-type" value={typeId} onChange={(e) => { setType(e.target.value); setArena(''); }}>
              <option value="">{tr('Do not create new classes')}</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name} · {label(t.level)}</option>)}
            </Select>
            <span className="hint">{tr('A new class is as long as its type says and gets a free horse of the arena.')}</span>
          </div>
          {type && (
            <div className="field">
              <label htmlFor="p-arena">{tr('In which arena or route')}</label>
              <Select id="p-arena" value={arenaId} onChange={(e) => setArena(e.target.value)}>
                <option value="">{tr('Choose…')}</option>
                {placesFor.map((a) => <option key={a.id} value={a.id}>{a.name}{a.opensAt ? ` · ${a.opensAt}–${a.closesAt}` : ''}</option>)}
              </Select>
            </div>
          )}
          {arena && !arena.coachId && (
            <div className="field">
              <label htmlFor="p-coach">{tr('Coach')}</label>
              <Select id="p-coach" value={coachId} onChange={(e) => setCoach(e.target.value)}>
                <option value="">{tr('Choose…')}</option>
                {coaches.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </div>
          )}

          {sessions && (
            <div className="field">
              <label>{tr('Dates to agree with the customer')} ({toBook} {tr('of')} {wanted})</label>
              <div style={{ maxHeight: 340, overflow: 'auto', display: 'grid', gap: 8 }}>
                {rows.map((row, i) => (
                  <div className="note" key={row.date}>
                    <b>{tr(WEEKDAYS[weekdayOf(row.date)]!)} {fmtDate(dayStartIso(row.date))} · {row.time}</b>
                    {!row.exact && <span className="sub"> {tr(row.full ? 'The class at this time is full.' : 'No class at this time.')}</span>}
                    <Select aria-label={`Choice for ${row.date}`} value={picks[i]} onChange={(e) => setChoices((c) => ({ ...c, [row.date]: e.target.value }))}>
                      {row.exact && <option value={row.exact.id}>{row.time} · {row.exact.title} · {row.exact.arenaName} · {places(free(row.exact))} {tr('free')}</option>}
                      {row.canCreate && <option value={CREATE}>{tr('Create a new class at')} {row.time}</option>}
                      {row.others.map((o) => <option key={o.id} value={o.id}>{tr('Instead')}: {localTime(o.startsAt)} · {o.title} · {o.arenaName}</option>)}
                      <option value={SKIP}>{tr('Skip this date, take a later week')}</option>
                    </Select>
                    <span className="sub">{tr('Horse')}: {picks[i] === CREATE ? tr('a free horse is chosen when you confirm') : picks[i] === SKIP ? '—' : horseLine(horses[picks[i]!])}</span>
                  </div>
                ))}
              </div>
              {toBook < wanted && <span className="hint">{tr('Not enough dates were found. Choose another day, or let new classes be created.')}</span>}
            </div>
          )}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn disabled={!!busy || !days.length || !wanted} onClick={() => void find()}>Show dates</Btn>
            {sessions && <Btn kind="primary" disabled={!!busy || !toBook} onClick={() => void confirm()}>{busy || `${tr('Confirm and book')} ${toBook}`}</Btn>}
          </div>
        </>}
      </div>
    </Modal>
  );
}
