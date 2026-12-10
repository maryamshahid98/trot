import { useState } from 'react';
import { api, post } from '../../api/client';
import { LEVELS } from '../../constants';
import { fmtDate, fmtTime, label } from '../../lib/format';
import { qs } from '../../lib/useApi';
import { FormDialog } from '../../ui/FormDialog';
import { Btn, Modal, Table, useAct } from '../../ui/kit';
import { opts } from '../../ui/pickers';

interface Ride { bookingId: string; title: string; startsAt: number; paid: boolean }
interface Preview { rides: Ride[]; limitedPackage: { name: string; levels: string[] } | null }

/** Changes a rider's level. Rides booked ahead are listed first, and cancelled only when the manager says OK. */
export function ChangeLevel({ rider, onClose, onDone }: { rider: { id: string; fullName: string; level: string }; onClose: () => void; onDone: () => void }) {
  const [ask, setAsk] = useState<(Preview & { level: string; reason: unknown }) | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useAct();
  const save = (level: string, reason: unknown, cancelRides: boolean) => post(`/riders/${rider.id}/level`, { level, reason, cancelRides });

  if (!ask) {
    return (
      <FormDialog title="Change level" submit="Change level" onClose={onClose} onDone={() => undefined} initial={{ level: rider.level }}
        fields={[{ name: 'level', label: 'Level', type: 'select', required: true, options: opts(LEVELS) }, { name: 'reason', label: 'Reason', type: 'text', required: true, hint: 'Say why the level is changing.' }]}
        onSubmit={async (v) => {
          const level = String(v.level);
          const found = await api<Preview>('GET', `/riders/${rider.id}/level-preview${qs({ level })}`);
          // The reason is checked by the save itself, so an empty one is refused before anything is listed.
          if ((found.rides.length || found.limitedPackage) && String(v.reason).trim()) { setAsk({ ...found, level, reason: v.reason }); return; }
          await save(level, v.reason, false);
          await act(async () => undefined, 'Rider level changed');
          onDone();
        }} />
    );
  }

  const count = ask.rides.length;
  const paid = ask.rides.filter((r) => r.paid).length;
  return (
    <Modal title={count ? `Cancel ${count} ${count === 1 ? 'ride' : 'rides'}?` : 'Change level?'} onClose={onClose} wide>
      <p>{rider.fullName} will move from {label(rider.level)} to {label(ask.level)}.{count > 0 && ` ${count === 1 ? 'This ride' : 'These rides'} will be cancelled, package rides go back, and the rider and coach are emailed.`}</p>
      {count > 0 && <Table rowKey={(r) => r.bookingId} rows={ask.rides} cols={[
        { head: 'When', cell: (r) => `${fmtDate(r.startsAt)}, ${fmtTime(r.startsAt)}` }, { head: 'Ride', cell: (r) => <b>{r.title}</b> }, { head: 'Paid at the office', cell: (r) => (r.paid ? 'Yes' : 'No') },
      ]} />}
      {paid > 0 && <p className="note">{paid} {paid === 1 ? 'ride was' : 'rides were'} paid for on its own, so refund or credit under Payments.</p>}
      {ask.limitedPackage && <p className="note">Their package "{ask.limitedPackage.name}" is only for {ask.limitedPackage.levels.map(label).join(', ')} rides, so it will not pay for {label(ask.level)} rides.</p>}
      <div className="form-actions">
        <Btn onClick={onClose}>{count ? 'Keep the level and rides' : 'Keep the level'}</Btn>
        <Btn kind="danger" disabled={busy} onClick={() => { setBusy(true); void act(() => save(ask.level, ask.reason, true), count ? `Level changed and ${count} ${count === 1 ? 'ride' : 'rides'} cancelled` : 'Rider level changed').then((ok) => (ok ? onDone() : setBusy(false))); }}>{count ? 'OK, change and cancel' : 'OK, change level'}</Btn>
      </div>
    </Modal>
  );
}
