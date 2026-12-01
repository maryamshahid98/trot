import { useState } from 'react';
import type { FormEvent } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { HORSE_STATUSES, MANAGER_ROLES } from '../constants';
import type { Role } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, fmtDateTime, money, places, zonedToIso } from '../lib/format';
import type { Horse, RideType } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { busyText, freeOptions, useAvailability } from '../lib/availability';
import { Badge, Btn, Modal } from '../ui/kit';

const WEEKS = [1, 2, 3, 4, 6, 8, 12];
const AVAILABLE = HORSE_STATUSES[0];

interface Result { startsAt: string; outcome: 'Published' | 'Draft' | 'Not created'; notes: string[] }

/**
 * Schedules a ride once or on the same day and time for several weeks, puts the chosen horses on every date and publishes
 * it. Each date is saved on its own with all the usual checks, so one clash never loses the other dates.
 */
export function NewRideDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const { user } = useAuth();
  const manager = MANAGER_ROLES.includes(user!.role as Role);
  const types = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId, includeInactive: 'false' })}` : null);
  const horses = useQuery<{ horses: Horse[] }>(branchId ? `/horses${qs({ branchId })}` : null);
  const [rideTypeId, setType] = useState('');
  const [arenaId, setArena] = useState('');
  const [coachId, setCoach] = useState('');
  const [startsAt, setStarts] = useState('');
  const [weeks, setWeeks] = useState(1);
  const [chosen, setChosen] = useState<string[]>([]);
  const [publish, setPublish] = useState(true);
  const [capacity, setCapacity] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);

  const type = types.data?.rideTypes.find((t) => t.id === rideTypeId);
  // Only horses that are fit to work and allowed at this place. The server checks everything again.
  const fit = (horses.data?.horses ?? []).filter((h) => h.status === AVAILABLE && h.arenaIds.includes(arenaId));
  const picked = chosen.filter((id) => fit.some((h) => h.id === id));
  const limit = Math.min(type?.capacity ?? 0, capacity ? Number(capacity) : (type?.capacity ?? 0));
  const first = startsAt.length >= 16 ? zonedToIso(startsAt) : null;
  const free = useAvailability({ branchId, startsAt: first, ...(first && type ? { endsAt: new Date(Date.parse(first) + type.durationMinutes * 60_000).toISOString(), minLevel: type.minLevel } : {}), format: 'ride' });
  const dates = startsAt ? Array.from({ length: weeks }, (_, i) => zonedToIso(`${addDays(startsAt.slice(0, 10), i * 7)}T${startsAt.slice(11, 16)}`)) : [];
  const offered = (list: { id: string; free: boolean }[] | undefined, id: string) => !!list?.some((x) => x.id === id && (x.free || reason.trim()));
  const ready = !!rideTypeId && !!first && offered(free.data?.arenas, arenaId) && offered(free.data?.coaches, coachId) && !busy;
  const willPublish = publish && picked.length > 0;
  const override = reason.trim() ? { override: { reason: reason.trim() } } : {};

  async function save(startIso: string): Promise<Result> {
    let id: string;
    try {
      id = (await post<{ id: string }>('/rides', { branchId, rideTypeId, arenaId, coachId, startsAt: startIso, ...(capacity ? { capacity: Number(capacity) } : {}), ...override })).id;
    } catch (e) {
      return { startsAt: startIso, outcome: 'Not created', notes: [errorText(e)] };
    }
    const notes: string[] = [];
    for (const horseId of picked) {
      try { await post(`/schedule/${id}/horses`, { horseId }); }
      catch (e) { notes.push(`${fit.find((h) => h.id === horseId)?.name}: ${errorText(e)}`); }
    }
    // A date is published only when every chosen horse is on it, so it never opens with fewer places than planned.
    if (!willPublish || notes.length) return { startsAt: startIso, outcome: 'Draft', notes };
    try {
      await post(`/schedule/${id}/publish`, override);
      return { startsAt: startIso, outcome: 'Published', notes };
    } catch (e) {
      return { startsAt: startIso, outcome: 'Draft', notes: [errorText(e)] };
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const done: Result[] = [];
    for (const [i, d] of dates.entries()) {
      setBusy(`${i + 1} / ${dates.length}`);
      done.push(await save(d));
    }
    setBusy('');
    setResults(done);
  }

  const close = () => (results?.some((r) => r.outcome !== 'Not created') ? onDone() : onClose());
  const select = (id: string, text: string, value: string, set: (v: string) => void, options: { value: string; label: string }[]) => (
    <div className="field">
      <label htmlFor={id}>{tr(text)} *</label>
      <select id={id} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{tr('Choose…')}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );

  return (
    <Modal title="New ride" onClose={close} wide>
      {results ? (
        <div className="form">
          <p><b>{results.filter((r) => r.outcome === 'Published').length}</b> {tr('published')}, <b>{results.filter((r) => r.outcome === 'Draft').length}</b> {tr('saved as draft')}, <b>{results.filter((r) => r.outcome === 'Not created').length}</b> {tr('not created')}</p>
          {results.map((r) => (
            <div className="note" key={r.startsAt}>
              <b>{fmtDateTime(r.startsAt)}</b>&nbsp; <Badge value={r.outcome} />
              {r.notes.map((n) => <div key={n}>{n}</div>)}
            </div>
          ))}
          <div className="form-actions"><Btn kind="primary" onClick={close}>Done</Btn></div>
        </div>
      ) : (
        <form className="form" onSubmit={submit} noValidate>
          {select('nr-type', 'Ride type', rideTypeId, (v) => { setType(v); const usual = types.data?.rideTypes.find((t) => t.id === v)?.arenaId; if (usual && !arenaId) setArena(usual); },
            (types.data?.rideTypes ?? []).map((t) => ({ value: t.id, label: `${t.name} · ${money(t.priceMinor)} · ${t.durationMinutes} min` })))}
          <div className="field">
            <label htmlFor="nr-starts">{tr('Starts')} *</label>
            <input id="nr-starts" type="datetime-local" value={startsAt} onChange={(e) => setStarts(e.target.value)} />
            {!first && <span className="hint">{tr('Choose the time first: only free places, guides and horses are then listed.')}</span>}
          </div>
          {select('nr-arena', 'Route or location', arenaId, setArena, freeOptions(free.data?.arenas, undefined, !!reason.trim()))}
          {select('nr-coach', 'Guide', coachId, setCoach, freeOptions(free.data?.coaches, undefined, !!reason.trim()))}
          {busyText(free.data?.coaches) && <span className="hint">{tr('Not free at this time')}: {busyText(free.data?.coaches)}</span>}
          <div className="field">
            <label htmlFor="nr-weeks">{tr('Repeat every week')}</label>
            <select id="nr-weeks" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {WEEKS.map((n) => <option key={n} value={n}>{n === 1 ? tr('Just this date') : `${n} ${tr('weeks')}`}</option>)}
            </select>
            {dates.length > 1 && <span className="hint">{dates.map((d) => fmtDateTime(d)).join(' · ')}</span>}
          </div>
          <div className="field">
            <label>{tr('Horses (put on every date)')}</label>
            {!arenaId ? <span className="hint">{tr('Choose the route or location first.')}</span>
              : !fit.length ? <span className="hint">{tr('No available horse is allowed at this place. Allow one under Horses, or save a draft.')}</span>
              : (
                <div className="checks">
                  {fit.map((h) => (
                    <label className="check" key={h.id}>
                      <input type="checkbox" checked={picked.includes(h.id)} onChange={() => setChosen((c) => (c.includes(h.id) ? c.filter((x) => x !== h.id) : [...c, h.id]))} />
                      {h.name}
                    </label>
                  ))}
                </div>
              )}
            {picked.length > 0 && type && <span className="hint">{tr('Places open on each date')}: {places(Math.min(picked.length, limit))}</span>}
          </div>
          <div className="field">
            <label htmlFor="nr-capacity">{tr('Riders (optional)')}</label>
            <input id="nr-capacity" type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
            <span className="hint">{tr('Can be lowered, never raised above the ride type.')}</span>
          </div>
          {manager && (
            <div className="field">
              <label htmlFor="nr-reason">{tr('Manager override reason')}</label>
              <input id="nr-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              <span className="hint">{tr('Only to knowingly override a clash, a closure, staff leave, the arena’s size or levels, or opening hours.')}</span>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={willPublish} disabled={!picked.length} onChange={(e) => setPublish(e.target.checked)} />
            {picked.length ? tr('Publish now, so riders can book') : tr('Choose horses to publish now. Without them it is saved as a draft.')}
          </label>
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" type="submit" disabled={!ready}>{busy ? `${tr('Saving…')} ${busy}` : willPublish ? 'Save and publish' : 'Save draft'}</Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}
