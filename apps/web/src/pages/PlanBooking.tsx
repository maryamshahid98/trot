import { useEffect, useMemo, useState } from 'react';
import { get, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { LEVELS, PAY_WITH } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtTime, isoToLocalInput, places, todayLocal, zonedToIso } from '../lib/format';
import { ridesCovered, ridesFor } from '../lib/packageRides';
import type { SessionPackage } from '../lib/packageRides';
import type { Arena, RideType, Slot } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { DateField } from '../ui/DateField';
import { Btn, Modal } from '../ui/kit';
import { useStaff } from '../ui/pickers';
import { Select } from '../ui/Select';
import type { Booked } from './BookSlots';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULT_TIME = '17:00';
const OTHER = 'other';
/** The slots are read this many days at a time. */
const PAGE_DAYS = 31;
/** How far ahead a plan may reach, so skipped dates can be made up later. */
const HORIZON_DAYS = 186;
const SLOT_MINUTES = 60;
const CREATE = 'create';
const SKIP = 'skip';

interface Row { date: string; time: string; exact: Slot | undefined; full: boolean; others: Slot[]; canCreate: boolean }
interface Line { when: string; text: string; ok: boolean }

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const localDay = (iso: string) => isoToLocalInput(iso).slice(0, 10);
const localTime = (iso: string) => isoToLocalInput(iso).slice(11, 16);
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/**
 * The customer says which days and times suit them; the matching weekly dates are shown, each with what can be done where there is
 * no slot at that time, and booked together from the package once the customer agrees.
 */
export function PlanBooking({ rider, pkg, onClose, onDone }: { rider: { id: string; fullName: string }; pkg: SessionPackage; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const { branchId } = useBranch();
  const arenas = useQuery<{ arenas: Arena[] }>(branchId ? `/arenas${qs({ branchId })}` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const coaches = useStaff('coach');
  const detail = useQuery<{ level: string }>(`/riders/${rider.id}`);
  // The same rule the server keeps: an arena takes riders at any of its levels or above.
  const level = detail.data?.level;
  const opens = (a: Arena | undefined) => !a || !a.supportedLevels.length || (!!level && a.supportedLevels.some((l) => LEVELS.indexOf(l as typeof LEVELS[number]) <= LEVELS.indexOf(level as typeof LEVELS[number])));
  const [openedAt] = useState(() => Date.now());
  const [start, setStart] = useState(todayLocal());
  const [wantedText, setCount] = useState('');
  const [times, setTimes] = useState<Record<number, string>>({});
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [chosenType, setType] = useState('');
  const [arenaId, setArena] = useState('');
  const [coachId, setCoach] = useState('');
  const [loaded, setLoaded] = useState<{ key: string; slots: Slot[] } | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const types = ridesFor(rides.data?.rideTypes ?? [], pkg);
  const only = types.length === 1 ? types[0] : undefined;
  const typeId = only?.id ?? chosenType;
  const type = types.find((t) => t.id === typeId);
  const most = type ? ridesCovered(pkg, type) : 0;
  const wanted = Math.min(Math.max(0, Number(wantedText === '' ? most : wantedText)), most);
  const days = Object.keys(times).map(Number).sort();
  // Read once, far enough ahead for every ride left, so tapping days and times never waits for the server.
  const chunks = most ? Math.ceil(Math.min(HORIZON_DAYS, (most + 4) * 7) / PAGE_DAYS) : 0;
  const key = chunks ? `${branchId}|${start}|${chunks}` : '';
  const slots = loaded && loaded.key === key ? loaded.slots : null;
  // Club day and time of each slot, worked out once: doing it on every tap made the window slow.
  const known = useMemo(() => (loaded?.slots ?? []).map((s) => { const at = isoToLocalInput(s.startsAt); return { s, date: at.slice(0, 10), time: at.slice(11, 16) }; }), [loaded]);

  // Where a new slot may be opened for this ride. Outdoor slots are added on the Slots screen.
  const canOpen = can('POST /slots') && !!type?.inArena;
  const placesFor = (arenas.data?.arenas ?? []).filter((a) => a.active && type && opens(a) && (type.anyArena || ((!type.arenaIds.length || type.arenaIds.includes(a.id)) && a.supportedLevels.includes(type.minLevel))));
  const arena = placesFor.find((a) => a.id === arenaId);
  const length = Math.max(SLOT_MINUTES, type?.durationMinutes ?? 0);
  const free = (s: Slot) => s.capacity - s.booked;
  const takes = (s: Slot) => !s.blocked && !!level && (s.outdoor || opens(arenas.data?.arenas.find((a) => a.id === s.arenaId))) && s.rideTypes.some((t) => t.id === typeId) && Date.parse(s.startsAt) > openedAt;

  const byDate = new Map<string, typeof known>();
  const offeredTimes = new Map<number, Set<string>>();
  for (const x of slots ? known : []) {
    if (!takes(x.s)) continue;
    const list = byDate.get(x.date);
    if (list) list.push(x); else byDate.set(x.date, [x]);
    if (free(x.s) > 0) {
      const day = weekdayOf(x.date);
      offeredTimes.set(day, (offeredTimes.get(day) ?? new Set<string>()).add(x.time));
    }
  }
  // The times offered for a weekday are those with a free place, so nothing has to be typed.
  const timesOn = (day: number) => [...(offeredTimes.get(day) ?? [])].sort();
  const shared = Object.values(times).find((t) => t && t !== OTHER);
  /** The time wanted on a weekday: the one tapped, or else the same as another day, or the first free one. */
  const timeOn = (day: number) => {
    const t = times[day];
    if (t === undefined) return undefined;
    if (t === OTHER) return typed[day] ?? DEFAULT_TIME;
    const offered = timesOn(day);
    return t || (shared && offered.includes(shared) ? shared : offered[0]);
  };

  /** One row for each preferred date, until enough of them are not skipped. */
  const rows: Row[] = [];
  const picks: string[] = [];
  if (slots && type) {
    let taken = 0;
    for (let i = 0; i < HORIZON_DAYS && taken < wanted; i++) {
      const date = addDays(start, i);
      const time = timeOn(weekdayOf(date));
      if (!time || Date.parse(zonedToIso(`${date}T${time}`)) <= openedAt) continue;
      const day = byDate.get(date) ?? [];
      const atTime = day.filter((x) => x.time === time).map((x) => x.s);
      const exact = atTime.find((s) => free(s) > 0 && (!arenaId || s.arenaId === arenaId)) ?? atTime.find((s) => free(s) > 0);
      const away = (x: { time: string }) => Math.abs(minutes(x.time) - minutes(time));
      const others = day.filter((x) => free(x.s) > 0 && x.s.id !== exact?.id).sort((a, b) => away(a) - away(b)).map((x) => x.s);
      // A new slot needs the arena open at that time and no other slot in it.
      const startsMs = Date.parse(zonedToIso(`${date}T${time}`));
      const endsMs = startsMs + length * 60_000;
      const inHours = !!arena && (arena.hours.length === 0 || arena.hours.some((x) => time >= x.from && minutes(time) + length <= minutes(x.to)));
      const clash = !!arena && slots.some((s) => s.arenaId === arena.id && Date.parse(s.startsAt) < endsMs && startsMs < Date.parse(s.endsAt));
      const canCreate = !exact && canOpen && inHours && !clash && minutes(time) + length < 24 * 60 && !!(arena?.coaches.length || coachId);
      const row: Row = { date, time, exact, full: !exact && atTime.length > 0, others, canCreate };
      const options = [...(exact ? [exact.id] : []), ...(canCreate ? [CREATE] : []), ...others.map((s) => s.id), SKIP];
      const pick = choices[date] && options.includes(choices[date]!) ? choices[date]! : options[0]!;
      rows.push(row);
      picks.push(pick);
      if (pick !== SKIP) taken += 1;
    }
  }
  const toBook = picks.filter((p) => p !== SKIP).length;

  const slotsBetween = async (first: string, last: string) => (await get<{ slots: Slot[] }>(`/slots${qs({ branchId, from: dayStartIso(first), to: dayEndIso(last) })}`)).slots;

  useEffect(() => {
    if (!key) return undefined;
    let stale = false;
    void (async () => {
      try {
        const pages = await Promise.all(Array.from({ length: chunks }, (_, i) => get<{ slots: Slot[] }>(`/slots${qs({ branchId, from: dayStartIso(addDays(start, i * PAGE_DAYS)), to: dayEndIso(addDays(start, (i + 1) * PAGE_DAYS - 1)) })}`)));
        if (!stale) { setLoaded({ key, slots: [...new Map(pages.flatMap((p) => p.slots).map((s) => [s.id, s])).values()] }); setError(null); }
      } catch (e) { if (!stale) setError(errorText(e)); }
    })();
    return () => { stale = true; };
  }, [key, chunks, branchId, start]);

  async function confirm() {
    setError(null);
    const done: Line[] = [];
    const ids: { id: string; when: string }[] = [];
    for (const [i, row] of rows.entries()) {
      const pick = picks[i]!;
      if (pick === SKIP) continue;
      setBusy(`${tr('Preparing')} ${ids.length + 1} / ${toBook}`);
      if (pick !== CREATE) {
        const s = slots!.find((x) => x.id === pick)!;
        ids.push({ id: s.id, when: `${fmtDate(s.startsAt)} ${fmtTime(s.startsAt)} · ${s.arenaName}` });
        continue;
      }
      const when = `${fmtDate(dayStartIso(row.date))} ${row.time} · ${arena!.name}`;
      try {
        const r = await post<{ created: number; skipped: { reason: string }[] }>('/slots', {
          branchId, arenaId, from: row.date, to: row.date, minutes: length, startTime: row.time, endTime: clock(minutes(row.time) + length), ...(arena!.coaches.length ? {} : { coachIds: [coachId] }),
        });
        const made = r.created ? (await slotsBetween(row.date, row.date)).find((s) => s.arenaId === arenaId && localDay(s.startsAt) === row.date && localTime(s.startsAt) === row.time) : undefined;
        if (made) ids.push({ id: made.id, when });
        else done.push({ when, text: `${tr('The slot could not be opened')}: ${r.skipped[0]?.reason ?? ''}`, ok: false });
      } catch (e) { done.push({ when, text: `${tr('The slot could not be opened')}: ${errorText(e)}`, ok: false }); }
    }
    if (ids.length) {
      setBusy(tr('Booking…'));
      try {
        // Booked as one set, so all the coming dates can later be cancelled together.
        const r = await post<Booked>('/slots/bookings', { slotIds: ids.map((x) => x.id), riderId: rider.id, rideTypeId: typeId, payWith: PAY_WITH.PACKAGE, packageId: pkg.id });
        for (const x of r.results) done.push({ when: ids.find((y) => y.id === x.slotId)!.when, text: x.status === 'failed' ? `${tr('not booked')}. ${x.message ?? ''}` : tr('Booked'), ok: x.status !== 'failed' });
      } catch (e) { done.push(...ids.map((x) => ({ when: x.when, text: errorText(e), ok: false }))); }
    }
    setBusy('');
    setLines(done);
  }

  /** A change to the preference starts the choices for each date again. */
  const reset = () => { setChoices({}); setError(null); };
  const toggle = (day: number) => { setTimes((t) => { const next = { ...t }; if (next[day] === undefined) next[day] = ''; else delete next[day]; return next; }); reset(); };
  const needsSlot = rows.some((r) => !r.exact);
  const close = () => (lines ? onDone() : onClose());

  return (
    <Modal title={`${tr('Book weekly')}: ${rider.fullName}`} onClose={close}>
      <div className="form">
        {lines ? <>
          <div className="note" role="status"><b>{lines.filter((l) => l.ok).length}</b> {tr('booked')}, <b>{lines.filter((l) => !l.ok).length}</b> {tr('not booked')}
            {lines.map((l) => <div key={`${l.when}${l.text}`}><b>{l.when}</b>: {l.text}</div>)}
          </div>
          <div className="form-actions"><Btn kind="primary" onClick={close}>Done</Btn></div>
        </> : <>
          <p className="sub">{pkg.name} · <b>{pkg.balance}</b> {tr('rides left')}{only ? ` · ${only.name}` : ''}</p>
          {!only && <div className="field">
            <label htmlFor="p-type">{tr('Ride Type')}</label>
            <Select id="p-type" value={typeId} onChange={(e) => { setType(e.target.value); setArena(''); reset(); }}>
              <option value="">{tr('Choose…')}</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>}

          <section className="step">
            <h3><i>1</i>{tr('Which days?')}</h3>
            <div className="day-chips" role="group" aria-label={tr('Which days?')}>
              {WEEKDAYS.map((name, i) => <button type="button" key={name} className={times[i] !== undefined ? 'on' : ''} aria-pressed={times[i] !== undefined} aria-label={name} onClick={() => toggle(i)}>{tr(name.slice(0, 3))}</button>)}
            </div>
          </section>
          {days.length > 0 && <section className="step">
            <h3><i>2</i>{tr('What time?')}</h3>
            {!slots && !error && <p className="sub">{tr('Looking…')}</p>}
          {slots && days.map((i) => (
            <div className="field" key={i}>
              <label>{tr(WEEKDAYS[i]!)} {tr('time')}</label>
              <div className="time-chips" role="group" aria-label={`${WEEKDAYS[i]} time`}>
                {timesOn(i).map((t) => <button type="button" key={t} className={timeOn(i) === t && times[i] !== OTHER ? 'on' : ''} onClick={() => { setTimes((x) => ({ ...x, [i]: t })); reset(); }}>{t}</button>)}
                {canOpen && <button type="button" className={times[i] === OTHER ? 'on' : ''} onClick={() => { setTimes((x) => ({ ...x, [i]: OTHER })); reset(); }}>{tr('Other time')}</button>}
                {!timesOn(i).length && <span className="sub">{tr('No free slots on this day.')}</span>}
              </div>
              {times[i] === OTHER && <div className="plan-other"><DateField type="time" aria-label={`${WEEKDAYS[i]} other time`} value={typed[i] ?? DEFAULT_TIME} onChange={(e) => { setTyped((x) => ({ ...x, [i]: e.target.value })); reset(); }} /></div>}
            </div>
          ))}
          </section>}
          <section className="step">
          <h3><i>3</i>{tr('How many, and from when?')}</h3>
          <div className="plan-pair">
            <div className="field">
              <label>{tr('How many rides?')}</label>
              <div className="stepper">
                <button type="button" aria-label={tr('Fewer rides')} disabled={wanted <= 1} onClick={() => { setCount(String(wanted - 1)); reset(); }}>−</button>
                <output aria-label={tr('Rides to book')}>{wanted}</output>
                <button type="button" aria-label={tr('More rides')} disabled={wanted >= most} onClick={() => { setCount(String(wanted + 1)); reset(); }}>+</button>
              </div>
            </div>
            <div className="field"><label htmlFor="p-start">{tr('Start from')}</label><DateField id="p-start" type="date" min={todayLocal()} value={start} onChange={(e) => { setStart(e.target.value); reset(); }} /></div>
          </div>
          </section>

          {slots && days.length > 0 && (
            <section className="step">
              <h3><i>4</i>{tr('Your dates')} ({toBook} {tr('of')} {wanted})</h3>
              <div className="plan-dates">
                {rows.map((row, i) => (
                  <div className={`plan-date${row.exact ? '' : ' warn'}`} key={row.date}>
                    <span><b>{fmtDate(dayStartIso(row.date))}</b>{!row.exact && <span className="sub">{tr(row.full ? 'Full at' : 'No slot at')} {row.time}</span>}</span>
                    <Select aria-label={`Choice for ${row.date}`} value={picks[i]} onChange={(e) => setChoices((c) => ({ ...c, [row.date]: e.target.value }))}>
                      {row.exact && <option value={row.exact.id}>{row.time} · {row.exact.arenaName} · {places(free(row.exact))} {tr('free')}</option>}
                      {row.canCreate && <option value={CREATE}>{tr('Open a new slot at')} {row.time}</option>}
                      {row.others.map((s) => <option key={s.id} value={s.id}>{tr('Instead')}: {localTime(s.startsAt)} · {s.arenaName}</option>)}
                      <option value={SKIP}>{tr('Skip this date')}</option>
                    </Select>
                  </div>
                ))}
              </div>
              {toBook < wanted && <span className="hint">{tr('Not enough dates were found. Try another day or time.')}</span>}
            </section>
          )}
          {/* Only asked when a date has nothing at the wanted time. */}
          {canOpen && slots && (needsSlot || arenaId) && (
            <div className="field">
              <label htmlFor="p-arena">{tr('Open the missing slots in')}</label>
              <Select id="p-arena" value={arenaId} onChange={(e) => setArena(e.target.value)}>
                <option value="">{tr('Do not open new slots')}</option>
                {placesFor.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </div>
          )}
          {arena && !arena.coaches.length && (
            <div className="field">
              <label htmlFor="p-coach">{tr('Coach')}</label>
              <Select id="p-coach" value={coachId} onChange={(e) => setCoach(e.target.value)}>
                <option value="">{tr('Choose…')}</option>
                {coaches.nameOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </div>
          )}
          <div className="sticky-foot">
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" disabled={!!busy || !slots || !toBook} onClick={() => void confirm()}>{busy || (slots && toBook ? `${tr('Book')} ${toBook} ${tr(toBook === 1 ? 'ride' : 'rides')}` : tr('Book'))}</Btn>
          </div>
          </div>
        </>}
      </div>
    </Modal>
  );
}
