import { horseLine, useRiderHorses } from '../lib/riderHorses';
import { useState } from 'react';
import { post } from '../api/client';
import { LEVELS } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtDateTime, label, places, todayLocal } from '../lib/format';
import type { Occurrence } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Load, Modal } from '../ui/kit';

const DAYS = 31;
/** The server books at most this many dates in one go. */
const AT_ONCE = 12;

export interface SessionPackage { id: string; name: string; balance: number; classFormats: string[]; rideTypeIds: string[] }
interface Result { results: { occurrenceId: string; status: string; message?: string; problems?: { message?: string }[] }[] }

/** Tick the classes or rides a package covers, and book them all at once. */
export function BookSessions({ rider, pkg, onClose, onDone }: { rider: { id: string; fullName: string; level: string }; pkg: SessionPackage; onClose: () => void; onDone: () => void }) {
  const { branchId } = useBranch();
  const [from, setFrom] = useState(todayLocal());
  const [openedAt] = useState(() => Date.now());
  const [picked, setPicked] = useState<Occurrence[]>([]);
  const [outcome, setOutcome] = useState<{ session: Occurrence; status: string; why: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);
  const most = Math.min(pkg.balance, AT_ONCE);
  const level = (l: string) => (LEVELS as readonly string[]).indexOf(l);
  // What the package covers, at the rider's level or below, with a free place. The server checks every rule again.
  const covered = (o: Occurrence) => (o.rideTypeId ? pkg.rideTypeIds.includes(o.rideTypeId) : pkg.classFormats.includes(o.format));
  const open = (list: Occurrence[]) => list
    .filter((o) => o.status === 'published' && Date.parse(o.startsAt) > openedAt && covered(o) && level(o.minLevel) <= level(rider.level) && (o.places ?? o.capacity) - o.booked > 0)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const horses = useRiderHorses(rider.id, open(q.data ?? []).map((o) => o.id));
  const toggle = (o: Occurrence) => setPicked((p) => (p.some((x) => x.id === o.id) ? p.filter((x) => x.id !== o.id) : [...p, o]));

  async function book() {
    setBusy(true);
    setError(null);
    try {
      const r = await post<Result>('/bookings/series', { occurrenceIds: picked.map((o) => o.id), riderId: rider.id, payWith: 'package', packageId: pkg.id });
      setOutcome(r.results.map((x) => ({ session: picked.find((o) => o.id === x.occurrenceId)!, status: x.status, why: x.problems?.map((p) => p.message).filter(Boolean).join(' ') || x.message || '' })));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  const close = () => (outcome ? onDone() : onClose());
  return (
    <Modal title={`${tr('Book sessions')}: ${rider.fullName}`} onClose={close} wide>
      <div className="form">
        {outcome ? <>
          <div className="note" role="status">
            {outcome.map((x) => <div key={x.session.id}><b>{fmtDateTime(x.session.startsAt)}</b> · {x.session.title}: {x.status === 'failed' ? `${tr('not booked')}. ${x.why}` : label(x.status)}</div>)}
          </div>
          <div className="form-actions"><Btn kind="primary" onClick={close}>Done</Btn></div>
        </> : <>
          <p className="sub">{pkg.name} · {pkg.balance} {tr('left')}. {tr('Chosen')}: <b>{picked.length}</b> {tr('of')} {most}</p>
          <div className="actions">
            <Btn small disabled={from <= todayLocal()} onClick={() => setFrom(addDays(from, -DAYS) < todayLocal() ? todayLocal() : addDays(from, -DAYS))}>‹ Earlier</Btn>
            <span className="sub">{fmtDate(dayStartIso(from))} – {fmtDate(dayStartIso(addDays(from, DAYS - 1)))}</span>
            <Btn small onClick={() => setFrom(addDays(from, DAYS))}>Later ›</Btn>
          </div>
          <Load q={q}>{(list) => {
            const rows = open(list);
            if (!rows.length) return <p>{tr('Nothing this package covers is open for this rider in these dates.')}</p>;
            return (
              <div className="checks" style={{ maxHeight: 320, overflow: 'auto', display: 'grid', gap: 8 }}>
                {rows.map((o) => {
                  const on = picked.some((x) => x.id === o.id);
                  return (
                    <label className="check" key={o.id}>
                      <input type="checkbox" checked={on} disabled={!on && picked.length >= most} onChange={() => toggle(o)} />
                      <span><b>{fmtDateTime(o.startsAt)}</b> · {o.title} · {o.arenaName} · {places((o.places ?? o.capacity) - o.booked)} {tr('free')}<br /><span className="sub">{tr('Horse')}: {horseLine(horses[o.id])}</span></span>
                    </label>
                  );
                })}
              </div>
            );
          }}</Load>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" disabled={busy || !picked.length} onClick={() => void book()}>{busy ? 'Working…' : `${tr('Book')} ${picked.length}`}</Btn>
          </div>
        </>}
      </div>
    </Modal>
  );
}
