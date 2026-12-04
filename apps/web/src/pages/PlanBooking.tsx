import { useState } from 'react';
import { get, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { PAY_WITH } from '../constants';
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
  const [openedAt] = useState(() => Date.now());
  const [start, setStart] = useState(todayLocal());
  const [wantedText, setCount] = useState('');
  const [times, setTimes] = useState<Record<number, string>>({});
  const [chosenType, setType] = useState('');
  const [arenaId, setArena] = useState('');
  const [coachId, setCoach] = useState('');
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const types = ridesFor(rides.data?.rideTypes ?? [], pkg);
  const typeId = chosenType || (types.some((t) => t.id === pkg.defaultRideTypeId) ? pkg.defaultRideTypeId! : '');
  const type = types.find((t) => t.id === typeId);
  const most = type ? ridesCovered(pkg, type) : 0;
  const wanted = Math.min(Math.max(0, Number(wantedText === '' ? most : wantedText)), most);
  const days = Object.keys(times).map(Number).sort();

  // Where a new slot may be opened for this ride. Outdoor slots are added on the Slots screen.
  const canOpen = can('POST /slots') && !!type?.inArena;
  const placesFor = (arenas.data?.arenas ?? []).filter((a) => a.active && type && (type.anyArena || ((!type.arenaIds.length || type.arenaIds.includes(a.id)) && a.supportedLevels.includes(type.minLevel))));
  const arena = placesFor.find((a) => a.id === arenaId);
  const length = Math.max(SLOT_MINUTES, type?.durationMinutes ?? 0);
  const free = (s: Slot) => s.capacity - s.booked;
  const takes = (s: Slot) => !s.blocked && s.rideTypes.some((t) => t.id === typeId) && Date.parse(s.startsAt) > openedAt;

  /** One row for each preferred date, until enough of them are not skipped. */
  const rows: Row[] = [];
  const picks: string[] = [];
  if (slots && type) {
    let taken = 0;
    for (let i = 0; i < HORIZON_DAYS && taken < wanted; i++) {
      const date = addDays(start, i);
      const time = times[weekdayOf(date)];
      if (!time || Date.parse(zonedToIso(`${date}T${time}`)) <= openedAt) continue;
      const day = slots.filter((s) => localDay(s.startsAt) === date);
      const atTime = day.filter((s) => takes(s) && localTime(s.startsAt) === time);
      const exact = atTime.find((s) => free(s) > 0 && (!arenaId || s.arenaId === arenaId)) ?? atTime.find((s) => free(s) > 0);
      const others = day.filter((s) => takes(s) && free(s) > 0 && s.id !== exact?.id).sort((a, b) => Math.abs(minutes(localTime(a.startsAt)) - minutes(time)) - Math.abs(minutes(localTime(b.startsAt)) - minutes(time)));
      // A new slot needs the arena open at that time and no other slot in it.
      const startsMs = Date.parse(zonedToIso(`${date}T${time}`));
      const endsMs = startsMs + length * 60_000;
      const inHours = !!arena && (arena.hours.length === 0 || arena.hours.some((x) => time >= x.from && minutes(time) + length <= minutes(x.to)));
      const clash = day.some((s) => s.arenaId === arena?.id && Date.parse(s.startsAt) < endsMs && startsMs < Date.parse(s.endsAt));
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

  async function find() {
    setBusy(tr('Looking…'));
    setError(null);
    setChoices({});
    try {
      const weeks = Math.ceil(wanted / Math.max(1, days.length)) + 8; // room for skipped weeks
      const span = Math.min(HORIZON_DAYS, weeks * 7);
      const all: Slot[] = [];
      for (let i = 0; i < span; i += PAGE_DAYS) all.push(...(await slotsBetween(addDays(start, i), addDays(start, i + PAGE_DAYS - 1))));
      setSlots([...new Map(all.map((s) => [s.id, s])).values()]);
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

  /** Any change to the preference makes the dates shown out of date. */
  const reset = () => { setSlots(null); setError(null); };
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
          <p className="sub">{pkg.name} · {pkg.balance} {tr('rides left')}. {tr('Ask the customer which days and times suit them.')}</p>
          <div className="field">
            <label htmlFor="p-type">{tr('Ride Type')} *</label>
            <Select id="p-type" value={typeId} onChange={(e) => { setType(e.target.value); setArena(''); reset(); }}>
              <option value="">{tr('Choose…')}</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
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
          <div className="field"><label htmlFor="p-count">{tr('Number of sessions')}</label><input id="p-count" type="number" min={1} max={most} value={wantedText === '' ? String(most || '') : wantedText} onChange={(e) => { setCount(e.target.value); reset(); }} /></div>
          {canOpen && (
            <div className="field">
              <label htmlFor="p-arena">{tr('If there is no slot at that time, open one in')}</label>
              <Select id="p-arena" value={arenaId} onChange={(e) => setArena(e.target.value)}>
                <option value="">{tr('Do not open new slots')}</option>
                {placesFor.map((a) => <option key={a.id} value={a.id}>{a.name}{a.hours.length ? ` · ${a.hours.map((x) => `${x.from}–${x.to}`).join(', ')}` : ''}</option>)}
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

          {slots && (
            <div className="field">
              <label>{tr('Dates to agree with the customer')} ({toBook} {tr('of')} {wanted})</label>
              <div style={{ maxHeight: 340, overflow: 'auto', display: 'grid', gap: 8 }}>
                {rows.map((row, i) => (
                  <div className="note" key={row.date}>
                    <b>{tr(WEEKDAYS[weekdayOf(row.date)]!)} {fmtDate(dayStartIso(row.date))} · {row.time}</b>
                    {!row.exact && <span className="sub"> {tr(row.full ? 'The slot at this time is full.' : 'No slot at this time.')}</span>}
                    <Select aria-label={`Choice for ${row.date}`} value={picks[i]} onChange={(e) => setChoices((c) => ({ ...c, [row.date]: e.target.value }))}>
                      {row.exact && <option value={row.exact.id}>{row.time} · {row.exact.arenaName} · {places(free(row.exact))} {tr('free')}</option>}
                      {row.canCreate && <option value={CREATE}>{tr('Open a new slot at')} {row.time}</option>}
                      {row.others.map((s) => <option key={s.id} value={s.id}>{tr('Instead')}: {localTime(s.startsAt)} · {s.arenaName}</option>)}
                      <option value={SKIP}>{tr('Skip this date, take a later week')}</option>
                    </Select>
                  </div>
                ))}
              </div>
              {toBook < wanted && <span className="hint">{tr('Not enough dates were found. Choose another day or time, or let new slots be opened.')}</span>}
            </div>
          )}
          <p className="sub">{tr('A suitable horse is set aside for each booking.')}</p>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn disabled={!!busy || !days.length || !wanted} onClick={() => void find()}>Show dates</Btn>
            {slots && <Btn kind="primary" disabled={!!busy || !toBook} onClick={() => void confirm()}>{busy || `${tr('Confirm and book')} ${toBook}`}</Btn>}
          </div>
        </>}
      </div>
    </Modal>
  );
}
