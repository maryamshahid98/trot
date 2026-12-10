import { useState } from 'react';
import { api, post } from '../api/client';
import { fmtDate, fmtTime, todayLocal } from '../lib/format';
import { errorText, qs, useQuery } from '../lib/useApi';
import { DateField } from '../ui/DateField';
import { Btn, Load, Modal, Table, useAct } from '../ui/kit';

interface Place { id: string; name: string; outdoor: boolean }
interface Blocked { closureId: string; placeId: string; name: string; reason: string }
interface Ride { id: string; title: string; arenaName: string; coachName: string; startsAt: number; riders: { name: string; paid: boolean; emailed: boolean }[] }

/**
 * Cancels the rides of one day, everywhere or in some places. The rides are listed first and cancelled only on OK, and the places
 * then take no bookings that day.
 */
export function CancelRides({ branchId, date, onClose, onDone }: { branchId: string; date: string; onClose: () => void; onDone: () => void }) {
  const [day, setDay] = useState(date < todayLocal() ? todayLocal() : date);
  const [all, setAll] = useState(true);
  const [ids, setIds] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [ask, setAsk] = useState<{ places: string[]; rides: Ride[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery<{ places: Place[]; blocked: Blocked[] }>(`/day-cancel${qs({ branchId, date: day })}`);
  const act = useAct();
  const body = () => ({ branchId, date: day, placeIds: all ? [] : ids });

  async function look() {
    if (!all && !ids.length) { setError('Choose at least one place.'); return; }
    if (!reason.trim()) { setError('Give a reason. Riders and coaches see it.'); return; }
    setBusy(true); setError(null);
    try { setAsk(await post<{ places: string[]; rides: Ride[] }>('/day-cancel/preview', body())); }
    catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  if (ask) {
    const count = ask.rides.length;
    const riders = ask.rides.flatMap((r) => r.riders);
    const paid = [...new Set(riders.filter((r) => r.paid).map((r) => r.name))];
    const call = [...new Set(riders.filter((r) => !r.emailed).map((r) => r.name))];
    return (
      <Modal title={count ? `Cancel ${count} ${count === 1 ? 'ride' : 'rides'}?` : 'Block this day?'} onClose={onClose} wide>
        <p>{ask.places.join(', ')} on {fmtDate(`${day}T12:00:00`)}: nobody will be able to book that day.{count > 0 && ` ${count === 1 ? 'This ride' : 'These rides'} will be cancelled, package rides go back, and the riders and coaches are emailed.`}{count === 0 && ' There are no booked rides to cancel.'}</p>
        {count > 0 && <Table rowKey={(r) => r.id} rows={ask.rides} cols={[
          { head: 'Time', cell: (r) => fmtTime(r.startsAt), width: '0.6fr' }, { head: 'Ride', cell: (r) => <b>{r.title}</b> }, { head: 'Place', cell: (r) => r.arenaName },
          { head: 'Coach', cell: (r) => r.coachName }, { head: 'Riders', cell: (r) => r.riders.map((x) => x.name).join(', ') || 'None', width: '1.6fr' },
        ]} />}
        {paid.length > 0 && <p className="note">Already paid, so refund or credit them under Payments: {paid.join(', ')}.</p>}
        {call.length > 0 && <p className="note">No email on record, so please call them: {call.join(', ')}.</p>}
        <div className="form-actions">
          <Btn onClick={() => setAsk(null)}>Back</Btn>
          <Btn kind="danger" disabled={busy} onClick={() => { setBusy(true); void act(() => post('/day-cancel', { ...body(), reason: reason.trim() }), count ? `${count} ${count === 1 ? 'ride' : 'rides'} cancelled and the day blocked` : 'The day is blocked').then((ok) => (ok ? onDone() : setBusy(false))); }}>{count ? 'OK, cancel rides' : 'OK, block the day'}</Btn>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Cancel rides" onClose={onClose}>
      <div className="form">
        <div className="field"><label htmlFor="cancel-date">Date</label><DateField id="cancel-date" type="date" min={todayLocal()} value={day} onChange={(e) => { if (e.target.value) { setDay(e.target.value); setIds([]); } }} /></div>
        <Load q={q}>{(d) => (
          <>
            <div className="field" role="group" aria-label="What to cancel">
              <b>What to cancel</b>
              <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> All rides</label>
              {!all && d.places.map((p) => (
                <label className="check" key={p.id}><input type="checkbox" checked={ids.includes(p.id)} onChange={(e) => setIds(e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id))} /> {p.name}{p.outdoor ? ' (outdoor)' : ''}</label>
              ))}
            </div>
            {d.blocked.length > 0 && (
              <div className="note">
                <b>Taking no bookings on this day</b>
                {d.blocked.map((x) => (
                  <div className="actions" key={x.closureId} style={{ justifyContent: 'space-between' }}>
                    <span>{x.name}: {x.reason}</span>
                    <Btn small onClick={() => void act(() => api('DELETE', `/arenas/${x.placeId}/closures/${x.closureId}`), `${x.name} can be booked again`).then(q.reload)}>Allow bookings again</Btn>
                  </div>
                ))}
              </div>
            )}
          </>
        )}</Load>
        <div className="field"><label htmlFor="cancel-reason">Reason</label><input id="cancel-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Close</Btn>
          <Btn kind="danger" disabled={busy || !q.data} onClick={() => void look()}>Show rides</Btn>
        </div>
      </div>
    </Modal>
  );
}
