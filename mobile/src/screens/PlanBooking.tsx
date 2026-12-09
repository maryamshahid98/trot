import { useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { errorText, get, post } from '../api';
import { useAuth } from '../auth';
import { Months, dayLabel, monthsFromNow } from '../Calendar';
import { PAY_WITH } from '../constants';
import { addDays, fmtDate, fmtTime, isoToLocalInput, todayLocal } from '../format';
import { tr } from '../i18n';
import { Icon, ICON } from '../Icon';
import { ridesCovered, ridesFor, tooFewRides } from '../packageRides';
import type { SessionPackage } from '../packageRides';
import { color, font, radius, space } from '../theme';
import type { Free, Mine, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { Block, Btn, ErrorText, FadeIn, Pill, ResultRow, Row, Sheet, Sub, Success, Text } from '../ui';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** The slots are read this many days at a time, the most the server gives in one go. */
const PAGE_DAYS = 62;
/** How far ahead a plan may reach, so skipped dates can be made up later. */
const HORIZON_DAYS = 186;
const SKIP = 'skip';
/** A date whose time is not free, still waiting for somebody to choose another. */
const UNDECIDED = '';

type Timed = Free & { day: string; time: string };
interface Row2 { date: string; time: string; exact: Timed | undefined; full: boolean; others: Timed[] }
interface Line { when: string; text: string; ok: boolean }
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** A date chosen from a calendar, for "Start from". */
function StartField({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const today = todayLocal();
  return (
    <Block title={tr('Start from')} delay={150}>
      <Pressable accessibilityRole="button" onPress={() => setOpen((o) => !o)}
        style={{ height: 48, borderRadius: radius.md, backgroundColor: color.alt, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 16 }}>{dayLabel(value)}</Text><Icon d={ICON.calendar} size={20} />
      </Pressable>
      {open && (
        <View style={{ backgroundColor: color.card, borderRadius: 20, padding: space.l }}>
          <Months offset={offset} onOffset={setOffset} onPick={(d) => { onChange(d); setOpen(false); }}
            info={(date) => ({ disabled: date < today, on: date === value, label: dayLabel(date) })} />
        </View>
      )}
    </Block>
  );
}

/**
 * A weekly plan, as on the website: the days and times that suit the rider are picked from the ride's real slot times, the matching
 * weekly dates are marked on a calendar (a date whose time is not free can be given another time or skipped), and all are booked
 * from the package in one go.
 */
export function PlanBooking({ rider, pkg, onClose, onDone }: { rider: Mine; pkg: SessionPackage; onClose: () => void; onDone: () => void }) {
  const { branch } = useAuth();
  const branchId = branch?.id ?? null;
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const [openedAt] = useState(() => Date.now());
  const [start, setStart] = useState(todayLocal());
  const [wantedText, setCount] = useState<number | null>(null);
  const [times, setTimes] = useState<Record<number, string>>({});
  const [chosenType, setType] = useState('');
  const [loaded, setLoaded] = useState<{ key: string; slots: Free[]; reason: string | null; lastDay?: string | null } | null>(null);
  const [shown, setShown] = useState(false);
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [month, setMonth] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);

  const allTypes = rides.data?.rideTypes ?? [];
  const types = ridesFor(allTypes, pkg);
  const typeId = chosenType || (types.some((t) => t.id === pkg.defaultRideTypeId) ? pkg.defaultRideTypeId! : '');
  const type = types.find((t) => t.id === typeId);
  const most = type ? ridesCovered(pkg, type) : 0;
  const wanted = Math.min(Math.max(0, wantedText ?? most), most);
  const days = Object.keys(times).map(Number).sort();
  const short = !!type && most === 0;

  const key = branchId && typeId ? `${branchId} ${typeId} ${rider.id} ${start}` : '';
  useEffect(() => {
    if (!key) return undefined;
    let stale = false;
    const pages = Array.from({ length: Math.ceil(HORIZON_DAYS / PAGE_DAYS) }, (_, i) => addDays(start, i * PAGE_DAYS));
    Promise.all(pages.map((from) => get<{ times: Free[]; reason?: string | null; lastDay?: string | null }>(`/availability${qs({ branchId, rideTypeId: typeId, riderId: rider.id, from, to: addDays(from, PAGE_DAYS - 1) })}`)))
      .then((r) => { if (!stale) setLoaded({ key, slots: [...new Map(r.flatMap((x) => x.times).map((s) => [s.id, s])).values()], reason: r[0]?.reason ?? null, lastDay: r[0]?.lastDay }); })
      .catch((e: unknown) => { if (!stale) setError(errorText(e)); });
    return () => { stale = true; };
  }, [key, branchId, typeId, rider.id, start]);
  const slots = key && loaded?.key === key ? loaded.slots : null;

  const free = (s: Free) => s.capacity - s.booked;
  /** The ride's slots by date, and the start times it has on each weekday. */
  const index = useMemo(() => {
    const byDate = new Map<string, Timed[]>();
    const tm = Array.from({ length: 7 }, () => new Set<string>());
    for (const s of slots ?? []) {
      if (s.blocked || !s.rideTypes.some((t) => t.id === typeId) || Date.parse(s.startsAt) <= openedAt) continue;
      const local = isoToLocalInput(s.startsAt);
      const slot: Timed = { ...s, day: local.slice(0, 10), time: local.slice(11, 16) };
      if (!byDate.has(slot.day)) byDate.set(slot.day, []);
      byDate.get(slot.day)!.push(slot);
      if (s.capacity > s.booked) tm[weekdayOf(slot.day)]!.add(slot.time);
    }
    return { byDate, times: tm.map((t) => [...t].sort()) };
  }, [slots, typeId, openedAt]);
  const timesOn = (weekday: number) => index.times[weekday]!;
  const unset = days.filter((d) => !timesOn(d).includes(times[d]!)).length;

  /** One entry for each preferred date, until enough of them are not skipped. */
  const openedLocal = useMemo(() => isoToLocalInput(new Date(openedAt).toISOString()), [openedAt]);
  const openedDay = openedLocal.slice(0, 10);
  const openedTime = openedLocal.slice(11, 16);
  const rows: Row2[] = [];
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
      const row: Row2 = { date, time, exact, full: !exact && atTime.length > 0, others };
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
        const r = await post<{ results: { slotId: string; status: string; message?: string }[] }>('/slots/bookings', { slotIds: ids.map((x) => x.id), riderId: rider.id, rideTypeId: typeId, payWith: PAY_WITH.PACKAGE, packageId: pkg.id, weekly: true });
        for (const x of r.results) done.push({ when: ids.find((y) => y.id === x.slotId)!.when, text: x.status === 'failed' ? `${tr('not booked')}. ${x.message ?? ''}` : tr('Booked'), ok: x.status !== 'failed' });
      } catch (e) { done.push(...ids.map((x) => ({ when: x.when, text: errorText(e), ok: false }))); }
    }
    setBusy('');
    setLines(done);
  }

  /** A change to the preference starts the dates afresh. */
  const reset = () => { setChoices({}); setShown(false); setOpenDate(null); setMonth(null); setError(null); };
  const close = () => (lines ? onDone() : onClose());

  if (lines) {
    const good = lines.filter((l) => l.ok).length;
    return (
      <Success ok={good > 0} title={good === 0 ? tr('Not booked') : good === lines.length ? tr('Weekly plan booked') : tr('Partly booked')} sub={`${good} ${tr('booked')}${lines.length - good ? `, ${lines.length - good} ${tr('not booked')}` : ''}`} onDone={close}>
        {lines.map((l) => <ResultRow key={`${l.when}${l.text}`} ok={l.ok} title={l.when} note={l.text} />)}
      </Success>
    );
  }

  return (
    <Sheet title={`${tr('Weekly plan')}: ${rider.fullName}`} onClose={close}>
      {<>
        <FadeIn>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 26, backgroundColor: color.pillOn }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: color.pillOnInk, fontFamily: font.semi, fontSize: 16 }} numberOfLines={1}>{pkg.name}</Text>
              <Text style={{ color: color.pillOnSub, fontSize: 13.5 }}>{tr('Choose the days and times that suit you.')}</Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ color: color.pillOnInk, fontFamily: font.displayBold, fontSize: 28, lineHeight: 32 }}>{pkg.balance}</Text>
              <Text style={{ color: color.pillOnSub, fontSize: 12.5 }}>{tr('rides left')}</Text>
            </View>
          </View>
        </FadeIn>
        <Block title={tr('Ride Type')} delay={60}>
          <Row>{types.map((t) => <Pill key={t.id} text={t.name} on={typeId === t.id} onPress={() => { setType(t.id); reset(); }} />)}</Row>
        </Block>
        {short && <ErrorText>{tooFewRides(allTypes, pkg, type!)}</ErrorText>}
        {!short && <>
          {typeId && !slots && !error && <Sub>{tr('Looking…')}</Sub>}
          {slots && !slots.length && <ErrorText>{loaded?.reason ?? tr('No slots for this ride at the moment. Please ask the club.')}</ErrorText>}
          {slots && slots.length > 0 && (
            <Block title={tr('Preferred days and time')} delay={120}>
              <Row>
                {WEEKDAYS.map((name, i) => {
                  const on = times[i] !== undefined;
                  const offered = timesOn(i);
                  return <Pill key={name} text={tr(name).slice(0, 3)} on={on} onPress={() => { if (!on && !offered.length) return; setTimes((t) => { const next = { ...t }; if (next[i] === undefined) next[i] = offered.length === 1 ? offered[0]! : ''; else delete next[i]; return next; }); reset(); }} />;
                })}
              </Row>
              {WEEKDAYS.map((name, i) => times[i] === undefined ? null : (
                <View key={name} style={{ gap: 6 }}>
                  <Text style={{ fontFamily: font.semi }}>{tr(name)}</Text>
                  <Row>{timesOn(i).map((t) => <Pill key={t} text={t} on={times[i] === t} onPress={() => { setTimes((x) => ({ ...x, [i]: t })); reset(); }} />)}</Row>
                </View>
              ))}
              {WEEKDAYS.some((_, i) => !timesOn(i).length) && <Sub>{tr('No slots')}: {WEEKDAYS.filter((_, i) => !timesOn(i).length).map((n) => tr(n)).join(', ')}</Sub>}
            </Block>
          )}
          <StartField value={start} onChange={(d) => { setStart(d); reset(); }} />
          <Block title={tr('Number of sessions')} hint={`${tr('This package covers')} ${most}`} delay={180}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.alt, borderRadius: 999, padding: 6 }}>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('Fewer')} disabled={wanted <= 1} onPress={() => { setCount(wanted - 1); reset(); }} style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center', opacity: wanted <= 1 ? 0.35 : 1 }}><Text style={{ fontSize: 24, lineHeight: 28 }}>−</Text></Pressable>
              <Text style={{ fontFamily: font.displayBold, fontSize: 28 }}>{wanted}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={tr('More')} disabled={wanted >= most} onPress={() => { setCount(wanted + 1); reset(); }} style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center', opacity: wanted >= most ? 0.35 : 1 }}><Text style={{ fontSize: 24, lineHeight: 28 }}>+</Text></Pressable>
            </View>
          </Block>
          {problem && !shown && (
            <View style={{ gap: space.s }}>
              <ErrorText>{tr('Some dates are not free at that time.')}</ErrorText>
              <Btn title={tr('Show dates')} onPress={() => setShown(true)} />
            </View>
          )}
          {calendar && (
            <Block title={tr('Your dates')} hint={`${toBook} ${tr('of')} ${wanted}`}>
              <View>
                <Months offset={shownMonth} onOffset={setMonth} lastDay={loaded?.lastDay} onPick={(d) => { if (choosable(d)) { setOpenDate(d); setMonth(shownMonth); } }} info={(date) => {
                  const mark = marks.get(date);
                  const said = mark?.badge === '?' ? tr('choose a time') : mark?.badge === '×' ? tr('skipped') : mark?.badge;
                  return { badge: mark?.badge, tone: mark?.badge === '?' || mark?.badge === '×' ? 'few' : 'many', on: !!mark && mark.badge !== '×', marked: date === openDate, still: !choosable(date), disabled: !mark, label: `${dayLabel(date)}${said ? `: ${said}` : ''}` };
                }} />
              </View>
              {openRow && (() => {
                const row = rows[openRow.i]!;
                return (
                  <View style={{ backgroundColor: color.field, borderRadius: 16, borderWidth: 1, borderColor: color.line, padding: space.l, gap: space.s }}>
                    <Text style={{ fontFamily: font.semi }}>{dayLabel(row.date)} · {row.time}</Text>
                    <ErrorText>{tr('This time is not free.')}</ErrorText>
                    <Row>
                      {row.others.map((s) => <Pill key={s.id} text={`${s.time} · ${s.arenaName}`} on={picks[openRow.i] === s.id} onPress={() => { setChoices((c) => ({ ...c, [row.date]: s.id })); setOpenDate(null); }} />)}
                      <Pill text={tr('Skip this date, take a later week')} on={picks[openRow.i] === SKIP} onPress={() => { setChoices((c) => ({ ...c, [row.date]: SKIP })); setOpenDate(null); }} />
                    </Row>
                  </View>
                );
              })()}
              {undecided > 0 && <ErrorText>{`${undecided} ${undecided === 1 ? tr('date needs a time. Tap the orange ? date.') : tr('dates need a time. Tap each orange ? date.')}`}</ErrorText>}
              {toBook + undecided < wanted && <Sub>{tr('Not enough free dates were found. Choose another day or time.')}</Sub>}
            </Block>
          )}
          <Sub>{tr('A suitable horse is set aside for each booking.')}</Sub>
        </>}
        <ErrorText>{error}</ErrorText>
        <Btn kind="primary" disabled={!!busy || !calendar || !toBook || undecided > 0 || unset > 0} title={busy || `${tr('Confirm and book')}${calendar ? ` ${toBook}` : ''}`} onPress={() => void confirm()} />
        <Btn title={tr('Cancel')} onPress={onClose} />
      </>}
    </Sheet>
  );
}
