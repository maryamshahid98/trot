import { Select } from '../ui/Select';
import { useState } from 'react';
import { api, post } from '../api/client';
import { tr } from '../i18n';
import { fmtDateTime, todayLocal } from '../lib/format';
import { useBranch } from '../lib/branch';
import { errorText, qs, useQuery } from '../lib/useApi';
import type { Horse } from '../lib/types';
import { DateField } from '../ui/DateField';
import { Badge, Btn, Load, Modal } from '../ui/kit';

export interface Upcoming {
  assignmentId: string; occurrenceId: string; title: string; startsAt: string; status: string; arenaName: string;
  riderId: string | null; riderName: string | null; booked: number; otherHorses: number; horseIds: string[];
}
interface Suggest { suitable: { id: string; name: string }[] }
/** One session in the answer of "replace on all sessions": replaced (with the new horse) or not changed (with the reason). */
interface Line { assignmentId: string; occurrenceId: string; title: string; startsAt: string; riderName: string | null; horseId?: string; horseName?: string; reason?: string }
interface Plan { preview: boolean; replaced: Line[]; skipped: Line[]; leftAlone: number; more: boolean }

const KEEP = '';
const REMOVE = 'remove';
const AUTO = 'auto';
/** A horse in one of these never comes back, so there is no "until" date to ask for. */
const FINAL = ['retired', 'deceased'];
/** A horse already on the session cannot be put on it a second time. */
const usable = (s: Suggest, ride: Upcoming) => s.suitable.filter((h) => !ride.horseIds.includes(h.id));

function Row({ ride, choice, onChoice, result }: { ride: Upcoming; choice: string; onChoice: (v: string) => void; result?: string }) {
  const sug = useQuery<Suggest>(`/schedule/${ride.occurrenceId}/horses/suggestions${ride.riderId ? `?riderId=${ride.riderId}` : ''}`);
  const list = sug.data ? usable(sug.data, ride) : [];
  const short = ride.booked > ride.otherHorses;
  return (
    <div className="note">
      <b>{ride.title}</b> · {fmtDateTime(ride.startsAt)} · {ride.arenaName} <Badge value={ride.status} />
      <div className="sub">
        {tr('Riders booked')}: {ride.booked} · {tr('Other fit horses')}: {ride.otherHorses}
        {ride.riderName && ` · ${tr('this horse is for')} ${ride.riderName}`}
        {short && <b> · {tr('Not enough horses without a replacement')}</b>}
      </div>
      <div className="field">
        <label htmlFor={`rh-${ride.assignmentId}`}>{tr('Replace with')}</label>
        <Select id={`rh-${ride.assignmentId}`} value={choice} onChange={(e) => onChoice(e.target.value)}>
          <option value={KEEP}>{sug.loading ? tr('Looking for suitable horses…') : tr('Decide later')}</option>
          {list.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          <option value={REMOVE}>{tr('No replacement: take the horse off (one place fewer)')}</option>
        </Select>
        {!sug.loading && !list.length && <span className="hint">{tr('No other horse is suitable and free at this time.')}</span>}
      </div>
      {result && <div role="status"><b>{result}</b></div>}
    </div>
  );
}

const Said = ({ r }: { r: Line }) => (
  <div className="sub">
    {fmtDateTime(r.startsAt)} · {r.title}{r.riderName ? ` · ${r.riderName}` : ''}{r.horseName ? ` → ${r.horseName}` : ''}
    {r.reason ? <> · <b>{r.reason}</b></> : null}
  </div>
);

/**
 * One choice for every upcoming session of the horse: a named horse, or the best fit for each session. "Preview" asks the server what would
 * happen and changes nothing; "Replace" then does exactly that. Sessions that cannot be covered keep the old horse and are listed with the
 * reason, to be decided one by one below.
 */
function ReplaceAll({ horse, fit, onApplied }: { horse: { id: string; name: string; status?: string }; fit: Horse[]; onApplied: () => void }) {
  const [pick, setPick] = useState('');
  const [until, setUntil] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [done, setDone] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const temporary = !FINAL.includes(horse.status ?? '');

  const change = (set: (v: string) => void) => (v: string) => { set(v); setPlan(null); setDone(null); setErr(''); };

  async function run(preview: boolean) {
    setBusy(true);
    setErr('');
    try {
      const r = await post<Plan>(`/horses/${horse.id}/replace-all`, { ...(pick === AUTO ? { auto: true } : { horseId: pick }), ...(until ? { until } : {}), preview });
      if (preview) { setPlan(r); setDone(null); } else { setDone(r); setPlan(null); onApplied(); }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const shown = plan ?? done;
  return (
    <div className="note">
      <b>{tr('Replace on all sessions at once')}</b>
      <div className="form">
        <div className="field">
          <label htmlFor="rh-all">{tr('Replace with')}</label>
          <Select id="rh-all" value={pick} disabled={busy} onChange={(e) => change(setPick)(e.target.value)}>
            <option value="">{tr('Choose…')}</option>
            <option value={AUTO}>{tr('The best fit for each session')}</option>
            {fit.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </Select>
          <span className="hint">{tr('Every rule for a single change still applies. A session that cannot be covered keeps this horse and is listed below.')}</span>
        </div>
        {temporary && (
          <div className="field">
            <label htmlFor="rh-until">{tr('Only sessions up to this date')}</label>
            <DateField id="rh-until" type="date" min={todayLocal()} value={until} disabled={busy} onChange={(e) => change(setUntil)(e.target.value)} />
            <span className="hint">{tr('Leave empty to cover every upcoming session. Later sessions keep this horse, for when it is fit again.')}</span>
          </div>
        )}
        <div className="form-actions">
          <Btn disabled={busy || !pick} onClick={() => void run(true)}>{busy ? 'Working…' : 'Preview'}</Btn>
          {plan && plan.replaced.length > 0 && <Btn kind="primary" disabled={busy} onClick={() => void run(false)}>{`${tr('Replace')} ${plan.replaced.length}`}</Btn>}
        </div>
      </div>
      {err && <div role="alert" className="error">{err}</div>}
      {shown && (
        <div role="status">
          <p>
            <b>{shown.replaced.length}</b> {tr(shown.preview ? 'can be replaced now' : shown.replaced.length === 1 ? 'session replaced' : 'sessions replaced')}
            {shown.skipped.length > 0 && <> · <b>{shown.skipped.length}</b> {tr('need a decision')}</>}
            {shown.leftAlone > 0 && <> · {shown.leftAlone} {tr('later sessions keep this horse')}</>}
            {shown.preview && <span className="hint"> · {tr('Nothing has been changed yet.')}</span>}
          </p>
          {shown.replaced.map((r) => <Said key={r.assignmentId} r={r} />)}
          {shown.skipped.map((r) => <Said key={r.assignmentId} r={r} />)}
          {shown.more && <p className="hint">{tr('There are more sessions than can be handled at once. Replace these, then open this again for the rest.')}</p>}
        </div>
      )}
    </div>
  );
}

/** A horse that cannot work is still down for rides. Replace it on all of them at once, or pick a replacement for each. */
export function ReplaceHorse({ horse, onClose }: { horse: { id: string; name: string; status?: string }; onClose: () => void }) {
  const { branchId } = useBranch();
  const q = useQuery<{ upcoming: Upcoming[] }>(`/horses/${horse.id}/upcoming`);
  const others = useQuery<{ horses: Horse[] }>(branchId ? `/horses${qs({ branchId })}` : null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const rides = q.data?.upcoming ?? [];
  const fit = (others.data?.horses ?? []).filter((h) => h.id !== horse.id && h.status === 'available');
  const todo = rides.filter((r) => choices[r.assignmentId]);

  async function apply() {
    setBusy(true);
    const notes: Record<string, string> = {};
    for (const r of todo) {
      const to = choices[r.assignmentId]!;
      try {
        if (to === REMOVE) await api('DELETE', `/schedule/${r.occurrenceId}/horses/${r.assignmentId}`);
        else await post(`/schedule/${r.occurrenceId}/horses/${r.assignmentId}/replace`, { horseId: to });
      } catch (e) {
        // The old horse stays on this ride, so nothing is lost: say why and carry on with the rest.
        notes[r.assignmentId] = errorText(e);
      }
    }
    setResults(notes);
    setChoices({});
    setBusy(false);
    q.reload();
  }

  return (
    <Modal title={`Replace ${horse.name}`} onClose={onClose} wide>
      <div className="form">
        <Load q={q}>{() => (rides.length === 0 && !applied ? <p>{horse.name} {tr('is not down for any upcoming class or ride.')}</p> : (
          <>
            {rides.length > 0 && <p className="sub">{rides.length} {tr(rides.length === 1 ? 'upcoming session uses' : 'upcoming sessions use')} {horse.name}. {tr('While the horse is not available, its place is not offered to riders.')}</p>}
            {/* Kept on screen after the last session is replaced, so the answer can still be read. */}
            <ReplaceAll horse={horse} fit={fit} onApplied={() => { setApplied(true); q.reload(); }} />
            {rides.map((r) => <Row key={r.assignmentId} ride={r} choice={choices[r.assignmentId] ?? KEEP} result={results[r.assignmentId]}
              onChoice={(v) => setChoices((c) => ({ ...c, [r.assignmentId]: v }))} />)}
          </>
        ))}</Load>
        <div className="form-actions">
          <Btn onClick={onClose}>Close</Btn>
          {rides.length > 0 && <Btn kind="primary" disabled={busy || !todo.length} onClick={() => void apply()}>{busy ? 'Working…' : `${tr('Save')} ${todo.length}`}</Btn>}
        </div>
      </div>
    </Modal>
  );
}
