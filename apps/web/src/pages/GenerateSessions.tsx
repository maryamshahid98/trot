import { DateField } from '../ui/DateField';
import { Select } from '../ui/Select';
import { useState } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, fmtDateTime, label, places, todayLocal } from '../lib/format';
import type { Arena, ClassType, RideType } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Modal } from '../ui/kit';
import { useStaff } from '../ui/pickers';

const DEFAULT_BREAK = 15;
/** Long ranges are sent in parts the server accepts. Each part ends on a Friday, so a horse's weekly limit is counted whole. */
const MAX_DAYS = 93;
const PART_DAYS = 28;
function parts(from: string, to: string, weekdays: number[]): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (let start = from; start <= to;) {
    const longest = addDays(start, PART_DAYS - 1);
    let end = longest;
    while (new Date(`${end}T00:00:00Z`).getUTCDay() !== 5 && end > start) end = addDays(end, -1);
    if (end <= start) end = longest;
    if (end > to) end = to;
    // A part with none of the chosen days has nothing to do.
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (weekdays.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) { out.push({ from: start, to: end }); break; }
    }
    start = addDays(end, 1);
  }
  return out;
}
/** Sunday first, numbered as the server expects. */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ALL_DAYS = WEEKDAYS.map((_, i) => i);
interface Choice { id: string; kind: 'class' | 'ride'; name: string; level: string }
interface Outcome { dryRun: boolean; created: { startsAt: string; title: string; places: number }[]; skipped: { startsAt: string; title: string; reason: string }[] }

/** Choose an arena and dates; the classes and rides inside its timings are created and published. */
export function GenerateSessionsDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const arenas = useQuery<{ arenas: Arena[] }>(branchId ? `/arenas${qs({ branchId })}` : null);
  const classes = useQuery<{ classTypes: ClassType[] }>(branchId ? `/class-types${qs({ branchId })}` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId, includeInactive: 'false' })}` : null);
  const coaches = useStaff('coach');
  const tomorrow = addDays(todayLocal(), 1);
  const [arenaId, setArena] = useState('');
  const [from, setFrom] = useState(tomorrow);
  const [to, setTo] = useState(addDays(tomorrow, 6));
  const [weekdays, setWeekdays] = useState<number[]>(ALL_DAYS);
  const [gap, setGap] = useState(String(DEFAULT_BREAK));
  const [coachId, setCoach] = useState('');
  const [off, setOff] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);

  const arena = arenas.data?.arenas.find((a) => a.id === arenaId);
  // Class types of a level the arena takes, ride types whose usual place it is, and rides that run in any arena (which take the arena's level).
  const choices: Choice[] = arena ? [
    ...(classes.data?.classTypes ?? []).filter((t) => t.active && arena.supportedLevels.includes(t.minLevel)).map((t): Choice => ({ id: t.id, kind: 'class', name: t.name, level: t.minLevel })),
    ...(rides.data?.rideTypes ?? []).filter((t) => t.active && (t.anyArena || (t.arenaId === arena.id && arena.supportedLevels.includes(t.minLevel)))).map((t): Choice => ({ id: t.id, kind: 'ride', name: t.name, level: t.anyArena ? arena.supportedLevels[0]! : t.minLevel })),
  ] : [];
  const ticked = choices.filter((x) => !off.includes(x.id));
  const coach = arena?.coachId ?? coachId;
  const ready = !!arena?.opensAt && !!coach && ticked.length > 0 && !!from && !!to && weekdays.length > 0 && !busy;

  /** Any change makes the preview out of date. */
  const change = <T,>(set: (v: T) => void) => (v: T) => { set(v); setOutcome(null); setError(null); };

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    const total: Outcome = { dryRun, created: [], skipped: [] };
    try {
      if (to > addDays(from, MAX_DAYS - 1)) throw new Error(`Choose at most ${MAX_DAYS} days at a time.`);
      const todo = parts(from, to, weekdays);
      if (!todo.length) throw new Error('None of the chosen days of the week falls inside these dates.');
      for (const [i, part] of todo.entries()) {
        setProgress(`${i + 1} / ${todo.length}`);
        const r = await post<Outcome>('/schedule/generate', {
          branchId, arenaId, ...(arena?.coachId ? {} : { coachId }), from: part.from, to: part.to, weekdays, breakMinutes: Number(gap || 0), dryRun,
          types: ticked.map((x) => ({ kind: x.kind, typeId: x.id })),
        });
        total.created.push(...r.created);
        total.skipped.push(...r.skipped);
      }
      setOutcome(total);
    } catch (e) {
      // Parts already saved stay saved: show them, so nobody creates them twice.
      if (!dryRun && total.created.length) setOutcome(total);
      setError(errorText(e));
    }
    finally { setBusy(false); setProgress(''); }
  }

  const saved = !!outcome && !outcome.dryRun;
  const close = () => (saved ? onDone() : onClose());
  const reasons = [...new Set(outcome?.skipped.map((s) => s.reason) ?? [])];

  return (
    <Modal title="Create classes and rides" onClose={close} wide>
      <div className="form">
        {!saved && <>
          <div className="field">
            <label htmlFor="g-arena">{tr('Arena or route')} *</label>
            <Select id="g-arena" value={arenaId} onChange={(e) => { change(setArena)(e.target.value); setOff([]); }}>
              <option value="">{tr('Choose…')}</option>
              {(arenas.data?.arenas ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
            {arena && <span className="hint">{arena.supportedLevels.map(label).join(', ')} · {arena.opensAt ? `${arena.opensAt}–${arena.closesAt}` : tr('no timings')} · {tr('capacity')} {arena.maxCapacity} · {arena.coachName ?? tr('any coach')} · {arena.horseCount} {tr('horses')}</span>}
          </div>
          {arena && !arena.horseCount && <div className="error" role="alert">{tr('Choose the horses of this arena first, under Administration. Without horses nothing is created.')}</div>}
          {arena && !arena.opensAt && <div className="error" role="alert">{tr('Set the opening and closing times of this arena first, under Administration.')}</div>}
          <div className="field"><label htmlFor="g-from">{tr('From date')} *</label><DateField id="g-from" type="date" min={todayLocal()} value={from} onChange={(e) => change(setFrom)(e.target.value)} /></div>
          <div className="field"><label htmlFor="g-to">{tr('To date')} *</label><DateField id="g-to" type="date" min={from} value={to} onChange={(e) => change(setTo)(e.target.value)} /><span className="hint">{tr('At most 3 months (93 days) at a time.')}</span></div>
          <div className="field">
            <label>{tr('Days')} *</label>
            <div className="checks">
              {WEEKDAYS.map((name, i) => (
                <label className="check" key={name}>
                  <input type="checkbox" checked={weekdays.includes(i)} onChange={() => change(setWeekdays)(weekdays.includes(i) ? weekdays.filter((x) => x !== i) : [...weekdays, i])} />
                  {tr(name)}
                </label>
              ))}
            </div>
            <span className="hint">{tr(weekdays.length ? 'Only the ticked days in this range are filled.' : 'Tick at least one day.')}</span>
          </div>
          {arena && !arena.coachId && (
            <div className="field">
              <label htmlFor="g-coach">{tr('Coach')} *</label>
              <Select id="g-coach" value={coachId} onChange={(e) => change(setCoach)(e.target.value)}>
                <option value="">{tr('Choose…')}</option>
                {coaches.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            </div>
          )}
          {arena?.opensAt && (
            <div className="field">
              <label>{tr('Types (they take turns through the day)')}</label>
              {!choices.length && <span className="hint">{tr('No class type matches this arena’s level, and no ride type uses it as its usual place.')}</span>}
              <div className="checks">
                {choices.map((x) => {
                  const on = !off.includes(x.id);
                  return (
                    <label className="check" key={x.id}>
                      <input type="checkbox" checked={on} onChange={() => change(setOff)(on ? [...off, x.id] : off.filter((i) => i !== x.id))} />
                      {x.name} · {x.kind === 'ride' ? tr('Ride') : tr('Class')} · {label(x.level)}
                    </label>
                  );
                })}
              </div>
              <span className="hint">{tr('Each session is as long as its type says. It gets free horses of this arena, and opens with as many places as it has horses. A horse never takes two sessions in a row, and a session with no free horse is not created.')}</span>
            </div>
          )}
          <div className="field"><label htmlFor="g-gap">{tr('Break between sessions (minutes)')}</label><input id="g-gap" type="number" min={0} value={gap} onChange={(e) => change(setGap)(e.target.value)} /></div>
        </>}

        {outcome && (
          <div className="note" role="status">
            <b>{outcome.created.length}</b> {tr(saved ? 'created and published' : 'can be created')}, <b>{outcome.skipped.length}</b> {tr('left out')}
            {reasons.map((r) => {
              const list = outcome.skipped.filter((s) => s.reason === r);
              return <details key={r}><summary>{list.length}: {r}</summary>{list.map((s) => <div key={`${s.startsAt}${s.title}`}>{fmtDateTime(s.startsAt)} · {s.title}</div>)}</details>;
            })}
            {outcome.created.length > 0 && <details><summary>{tr('Show the sessions')}</summary>{outcome.created.map((s) => <div key={`${s.startsAt}${s.title}`}>{fmtDateTime(s.startsAt)} · {s.title} · {places(s.places)}</div>)}</details>}
          </div>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          {saved ? <Btn kind="primary" onClick={close}>Done</Btn> : <>
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn disabled={!ready} onClick={() => void run(true)}>Preview</Btn>
            <Btn kind="primary" disabled={!ready} onClick={() => void run(false)}>{busy ? `Working… ${progress}` : 'Create and publish'}</Btn>
          </>}
        </div>
      </div>
    </Modal>
  );
}
