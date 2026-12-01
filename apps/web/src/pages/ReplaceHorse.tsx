import { useState } from 'react';
import { api, get, post } from '../api/client';
import { tr } from '../i18n';
import { fmtDateTime } from '../lib/format';
import { useBranch } from '../lib/branch';
import { errorText, qs, useQuery } from '../lib/useApi';
import type { Horse } from '../lib/types';
import { Badge, Btn, Load, Modal } from '../ui/kit';

export interface Upcoming {
  assignmentId: string; occurrenceId: string; title: string; startsAt: string; status: string; arenaName: string;
  riderId: string | null; riderName: string | null; booked: number; otherHorses: number; horseIds: string[];
}
interface Suggest { suitable: { id: string; name: string }[] }

const KEEP = '';
const REMOVE = 'remove';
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
        <select id={`rh-${ride.assignmentId}`} value={choice} onChange={(e) => onChoice(e.target.value)}>
          <option value={KEEP}>{sug.loading ? tr('Looking for suitable horses…') : tr('Decide later')}</option>
          {list.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          <option value={REMOVE}>{tr('No replacement: take the horse off (one place fewer)')}</option>
        </select>
        {!sug.loading && !list.length && <span className="hint">{tr('No other horse is suitable and free at this time.')}</span>}
      </div>
      {result && <div role="status"><b>{result}</b></div>}
    </div>
  );
}

/** A horse that cannot work is still down for rides. Pick a replacement for each, or one horse for all of them. */
export function ReplaceHorse({ horse, onClose }: { horse: { id: string; name: string }; onClose: () => void }) {
  const { branchId } = useBranch();
  const q = useQuery<{ upcoming: Upcoming[] }>(`/horses/${horse.id}/upcoming`);
  const others = useQuery<{ horses: Horse[] }>(branchId ? `/horses${qs({ branchId })}` : null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, string>>({});
  const [forAll, setForAll] = useState('');
  const [busy, setBusy] = useState(false);
  const rides = q.data?.upcoming ?? [];
  const fit = (others.data?.horses ?? []).filter((h) => h.id !== horse.id && h.status === 'available');
  const todo = rides.filter((r) => choices[r.assignmentId]);

  // One horse for every ride: it is selected only where it is suitable and free, and the others are left for you to decide.
  async function chooseForAll(horseId: string) {
    setForAll(horseId);
    if (!horseId) return;
    setBusy(true);
    const next: Record<string, string> = {};
    const notes: Record<string, string> = {};
    for (const r of rides) {
      try {
        const s = await get<Suggest>(`/schedule/${r.occurrenceId}/horses/suggestions${r.riderId ? `?riderId=${r.riderId}` : ''}`);
        if (usable(s, r).some((h) => h.id === horseId)) next[r.assignmentId] = horseId;
        else notes[r.assignmentId] = tr('The horse chosen for all cannot take this one.');
      } catch (e) { notes[r.assignmentId] = errorText(e); }
    }
    setChoices(next);
    setResults(notes);
    setBusy(false);
  }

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
    setForAll('');
    setBusy(false);
    q.reload();
  }

  return (
    <Modal title={`Replace ${horse.name}`} onClose={onClose} wide>
      <div className="form">
        <Load q={q}>{() => (rides.length === 0 ? <p>{horse.name} {tr('is not down for any upcoming class or ride.')}</p> : (
          <>
            <p className="sub">{rides.length} {tr(rides.length === 1 ? 'upcoming session uses' : 'upcoming sessions use')} {horse.name}. {tr('While the horse is not available, its place is not offered to riders.')}</p>
            {rides.length > 1 && (
              <div className="field">
                <label htmlFor="rh-all">{tr('Use one horse for all of them')}</label>
                <select id="rh-all" value={forAll} disabled={busy} onChange={(e) => void chooseForAll(e.target.value)}>
                  <option value="">{tr('Choose…')}</option>
                  {fit.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </select>
              </div>
            )}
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
