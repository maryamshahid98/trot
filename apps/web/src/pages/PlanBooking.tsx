import { useEffect, useMemo, useState } from 'react';
import { get, post } from '../api/client';
import { PAY_WITH } from '../constants';
import { useAuth } from '../auth/AuthContext';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayStartIso, fmtDate, fmtTime, isoToLocalInput, todayLocal } from '../lib/format';
import { ridesCovered, ridesFor, tooFewRides } from '../lib/packageRides';
import type { SessionPackage } from '../lib/packageRides';
import type { RideType, Slot } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { DateField } from '../ui/DateField';
import { Btn, Modal } from '../ui/kit';
import { Months, monthsFromNow } from './BookingCalendar';
import { Select } from '../ui/Select';
import type { Booked } from './BookSlots';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The slots are read this many days at a time, the most the server gives in one go. */
const PAGE_DAYS = 62;
/** How far ahead a plan may reach, so skipped dates can be made up later. */
const HORIZON_DAYS = 186;
const SKIP = 'skip';
/** A date whose time is not free, still waiting for somebody to choose another. */
const UNDECIDED = '';

/** A free slot with its date and start time as the club's clock shows them, worked out once. */
type Timed = Slot & { day: string; time: string };
interface Row { date: string; time: string; exact: Timed | undefined; full: boolean; others: Timed[] }
interface Line { when: string; text: string; ok: boolean }

const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The days and times that suit the customer are picked from the ride's real slot times; the matching weekly dates are marked
 * on a calendar, where a date whose time is not free can be given another time or skipped, and all are booked from the package.
 */
export function PlanBooking({ rider, pkg, onClose, onDone }: { rider: { id: string; fullName: string }; pkg: SessionPackage; onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const family = useAuth().user?.role === 'customer';
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const [openedAt] = useState(() => Date.now());
  const [start, setStart] = useState(todayLocal());
  /** What is typed in Number of sessions; null until somebody types, which means as many as the package covers. */
  const [wantedText, setCount] = useState<string | null>(null);
  const [times, setTimes] = useState<Record<number, string>>({});
  const [chosenType, setType] = useState('');
  /** The free slots of the chosen ride, read for the key they were asked with. */
  const [loaded, setLoaded] = useState<{ key: string; slots: Slot[]; reason: string | null; lastDay?: string | null } | null>(null);
  const [shown, setShown] = useState(false);
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [month, setMonth] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const types = ridesFor(rides.data?.rideTypes ?? [], pkg);
  const typeId = chosenType || (types.some((t) => t.id === pkg.defaultRideTypeId) ? pkg.defaultRideTypeId! : '');
  const type = types.find((t) => t.id === typeId);
  const most = type ? ridesCovered(pkg, type) : 0;
  const wanted = Math.min(Math.max(0, Math.floor(Number(wantedText ?? most)) || 0), most);
  const days = Object.keys(times).map(Number).sort();
  const short = !!type && most === 0;

  const key = branchId && typeId ? `${branchId} ${typeId} ${rider.id} ${start}` : '';
  useEffect(() => {
    if (!key) return undefined;
    let stale = false;
    const pages = Array.from({ length: Math.ceil(HORIZON_DAYS / PAGE_DAYS) }, (_, i) => addDays(start, i * PAGE_DAYS));
    Promise.all(pages.map((from) => get<{ times: Slot[]; reason?: string | null; lastDay?: string | null }>(`/availability${qs({ branchId, rideTypeId: typeId, riderId: rider.id, from, to: addDays(from, PAGE_DAYS - 1) })}`)))
      .then((r) => { if (!stale) setLoaded({ key, slots: [...new Map(r.flatMap((x) => x.times).map((s) => [s.id, s])).values()], reason: r[0]?.reason ?? null, lastDay: r[0]?.lastDay }); })
      .catch((e: unknown) => { if (!stale) setError(errorText(e)); });
    return () => { stale = true; };
  }, [key, branchId, typeId, rider.id, start]);
  const slots = key && loaded?.key === key ? loaded.slots : null;

  const free = (s: Slot) => s.capacity - s.booked;
  /** The ride's slots by date, and the start times it has on each weekday. */
  const index = useMemo(() => {
    const byDate = new Map<string, Timed[]>();
    const times = Array.from({ length: 7 }, () => new Set<string>());
    for (const s of slots ?? []) {
      if (s.blocked || !s.rideTypes.some((t) => t.id === typeId) || Date.parse(s.startsAt) <= openedAt) continue;
      const local = isoToLocalInput(s.startsAt);
      const slot: Timed = { ...s, day: local.slice(0, 10), time: local.slice(11, 16) };
      if (!byDate.has(slot.day)) byDate.set(slot.day, []);
      byDate.get(slot.day)!.push(slot);
      if (s.capacity > s.booked) times[weekdayOf(slot.day)]!.add(slot.time);
    }
    return { byDate, times: times.map((t) => [...t].sort()) };
  }, [slots, typeId, openedAt]);
  const timesOn = (weekday: number) => index.times[weekday]!;
  const unset = days.filter((d) => !timesOn(d).includes(times[d]!)).length;

  /** One entry for each preferred date, until enough of them are not skipped. */
  const openedLocal = useMemo(() => isoToLocalInput(new Date(openedAt).toISOString()), [openedAt]);
  const openedDay = openedLocal.slice(0, 10);
  const openedTime = openedLocal.slice(11, 16);
  const rows: Row[] = [];
  const picks: string[] = [];
  if (slots && type) {
    let taken = 0;
    for (let i = 0; i < HORIZON_DAYS && taken < wanted; i++) {
      const date = addDays(start, i);
      const time = times[weekdayOf(date)];
      if (!time || !timesOn(weekdayOf(date)).includes(time)) continue;
      const day = index.byDate.get(date) ?? [];
      // Today's time that has already gone is not a date to book.
      if (i === 0 && date === openedDay && time <= openedTime) continue;
      const atTime = day.filter((s) => s.time === time);
      const exact = atTime.find((s) => free(s) > 0);
      const others = day.filter((s) => free(s) > 0 && s.id !== exact?.id).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      const row: Row = { date, time, exact, full: !exact && atTime.length > 0, others };
      const options = [...(exact ? [exact.id] : []), ...others.map((s) => s.id), SKIP];
      const pick = choices[date] && options.includes(choices[date]!) ? choices[date]! : exact ? exact.id : others.length ? UNDECIDED : SKIP;
      rows.push(row);
      picks.push(pick);
      if (pick !== SKIP) taken += 1;
    }
  }
  const toBook = picks.filter((p) => p !== SKIP && p !== UNDECIDED).length;
  const undecided = picks.filter((p) => p === UNDECIDED).length;
  /** Every date looked at, with what its calendar box says: the time to be booked, '?' still to choose, '×' skipped. */
  const marks = new Map(rows.map((row, i) => {
    const pick = picks[i]!;
    const s = pick === SKIP || pick === UNDECIDED ? undefined : slots!.find((x) => x.id === pick);
    return [row.date, { i, badge: s ? fmtTime(s.startsAt) : pick === UNDECIDED ? '?' : '×' }] as const;
  }));
  // When every date is free the calendar comes by itself; otherwise it is asked for, so nothing is changed unseen.
  const problem = rows.some((r) => !r.exact);
  const calendar = rows.length > 0 && (!problem || shown);
  const choosable = (date: string) => { const m = marks.get(date); return !!m && !rows[m.i]!.exact && rows[m.i]!.others.length > 0; };
  const openRow = openDate && choosable(openDate) ? marks.get(openDate) : undefined;
  const shownMonth = month ?? Math.max(0, monthsFromNow(rows.find((r) => !r.exact)?.date ?? rows[0]?.date ?? start));

  async function confirm() {
    setError(null);
    const done: Line[] = [];
    const ids: { id: string; when: string }[] = [];
    for (const i of rows.keys()) {
      const pick = picks[i]!;
      if (pick === SKIP) continue;
      const s = slots!.find((x) => x.id === pick)!;
      ids.push({ id: s.id, when: `${fmtDate(s.startsAt)} ${fmtTime(s.startsAt)} · ${s.arenaName}` });
    }
    if (ids.length) {
      setBusy(tr('Booking…'));
      try {
        // Booked as one set, so all the coming dates can later be cancelled together.
        const r = await post<Booked>('/slots/bookings', { slotIds: ids.map((x) => x.id), riderId: rider.id, rideTypeId: typeId, payWith: PAY_WITH.PACKAGE, packageId: pkg.id, weekly: true });
        for (const x of r.results) done.push({ when: ids.find((y) => y.id === x.slotId)!.when, text: x.status === 'failed' ? `${tr('not booked')}. ${x.message ?? ''}` : tr('Booked'), ok: x.status !== 'failed' });
      } catch (e) { done.push(...ids.map((x) => ({ when: x.when, text: errorText(e), ok: false }))); }
    }
    setBusy('');
    setLines(done);
  }

  /** A change to the preference starts the dates afresh. */
  const reset = () => { setChoices({}); setShown(false); setOpenDate(null); setMonth(null); setError(null); };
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
          <p className="sub">{pkg.name} · {pkg.balance} {tr('rides left')}. {tr(family ? 'Choose the days and times that suit you.' : 'Ask the customer which days and times suit them.')}</p>
          <div className="field">
            <label htmlFor="p-type">{tr('Ride Type')} *</label>
            <Select id="p-type" value={typeId} onChange={(e) => { setType(e.target.value); reset(); }}>
              <option value="">{tr('Choose…')}</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </div>
          {short && <div className="note" role="alert">{tooFewRides(rides.data?.rideTypes ?? [], pkg, type, family)}</div>}
          {!short && <>
          {typeId && !slots && !error && <p className="sub" role="status">{tr('Looking…')}</p>}
          {slots && !slots.length && <div className="note" role="alert">{loaded?.reason ?? tr(family ? 'No slots for this ride at the moment. Please ask the club.' : 'No slots for this ride. Add opening times and a coach.')}</div>}
          {slots && slots.length > 0 && <>
            <div className="field">
              <label>{tr('Preferred days and time')} *</label>
              {WEEKDAYS.map((name, i) => {
                const on = times[i] !== undefined;
                const offered = timesOn(i);
                return (
                  <div className="actions" key={name}>
                    <label className="check" style={{ minWidth: 140 }}>
                      <input type="checkbox" checked={on} disabled={!on && !offered.length} onChange={() => { setTimes((t) => { const next = { ...t }; if (next[i] === undefined) next[i] = offered.length === 1 ? offered[0]! : ''; else delete next[i]; return next; }); reset(); }} />
                      {tr(name)}
                    </label>
                    {on && (
                      <Select aria-label={`${name} time`} value={offered.includes(times[i]!) ? times[i]! : ''} onChange={(e) => { setTimes((t) => ({ ...t, [i]: e.target.value })); reset(); }}>
                        <option value="">{tr('Choose a time…')}</option>
                        {offered.map((t) => <option key={t} value={t}>{t}</option>)}
                      </Select>
                    )}
                    {!offered.length && <span className="sub">{tr('No slots')}</span>}
                  </div>
                );
              })}
            </div>
          </>}
          <div className="field"><label htmlFor="p-start">{tr('Start from')}</label><DateField id="p-start" type="date" min={todayLocal()} value={start} onChange={(e) => { setStart(e.target.value); reset(); }} /></div>
          <div className="field"><label htmlFor="p-count">{tr('Number of sessions')}</label><input id="p-count" type="number" min={1} max={most} value={wantedText ?? String(most || '')} onChange={(e) => { setCount(e.target.value); reset(); }} /></div>
          {wantedText !== null && wanted === 0 && <span className="error" role="status">{tr('Enter the number of sessions.')}</span>}
          {Number(wantedText ?? 0) > most && most > 0 && <span className="error" role="status">{tr('This package covers')} {most} {tr(most === 1 ? 'session of this ride.' : 'sessions of this ride.')}</span>}
          {problem && !shown && (
            <div className="actions">
              <span className="error" role="status">{tr('Some dates are not free at that time.')}</span>
              <Btn onClick={() => setShown(true)}>Show dates</Btn>
            </div>
          )}
          {calendar && (
            <div className="field">
              <label>{tr(family ? 'Your dates' : 'Dates to agree with the customer')} ({toBook} {tr('of')} {wanted})</label>
              <div className="bcal-drop">
                <Months offset={shownMonth} onOffset={setMonth} lastDay={loaded?.lastDay} onPick={(d) => { if (choosable(d)) { setOpenDate(d); setMonth(shownMonth); } }} info={(date) => {
                  const mark = marks.get(date);
                  const said = mark?.badge === '?' ? tr('choose a time') : mark?.badge === '×' ? tr('skipped') : mark?.badge;
                  return { badge: mark?.badge, tone: mark?.badge === '?' || mark?.badge === '×' ? 'few' : 'many', on: !!mark && mark.badge !== '×', marked: date === openDate, still: !choosable(date), disabled: !mark, label: `${fmtDate(dayStartIso(date))}${said ? `: ${said}` : ''}` };
                }} />
              </div>
              {openRow && (() => {
                const row = rows[openRow.i]!;
                return (
                  <div className="note">
                    <b>{fmtDate(dayStartIso(row.date))} · {row.time}</b>
                    <span className="error"> {tr('This time is not free.')}</span>
                    <Select aria-label={`Choice for ${row.date}`} value={picks[openRow.i]!} onChange={(e) => { setChoices((c) => ({ ...c, [row.date]: e.target.value })); setOpenDate(null); }}>
                      <option value={UNDECIDED}>{tr('Choose another time…')}</option>
                      {row.others.map((s) => <option key={s.id} value={s.id}>{s.time} · {s.arenaName}</option>)}
                      <option value={SKIP}>{tr('Skip this date, take a later week')}</option>
                    </Select>
                  </div>
                );
              })()}
              {undecided > 0 && <span className="error" role="status">{undecided} {tr(undecided === 1 ? 'date needs a time. Click the orange ? date.' : 'dates need a time. Click each orange ? date.')}</span>}
              {toBook + undecided < wanted && <span className="hint">{tr('Not enough free dates were found. Choose another day or time.')}</span>}
            </div>
          )}
          <p className="sub">{tr('A suitable horse is set aside for each booking.')}</p>
          </>}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" disabled={!!busy || !calendar || !toBook || undecided > 0 || unset > 0} onClick={() => void confirm()}>{busy || `${tr('Confirm and book')}${calendar ? ` ${toBook}` : ''}`}</Btn>
          </div>
        </>}
      </div>
    </Modal>
  );
}
