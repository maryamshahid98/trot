import { useState } from 'react';
import { post } from '../api/client';
import { fmtDateTime, zonedToIso } from '../lib/format';
import type { Arena } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Modal, Table, useAct } from '../ui/kit';

interface Ride { id: string; title: string; coachName: string; startsAt: number; riders: { name: string; paid: boolean; emailed: boolean }[] }
interface Body { from: string; to: string; reason: unknown }

/** Closes an arena for a time. If rides are planned then, they are listed first, and cancelled only when the manager says OK. */
export function AddClosure({ arena, onClose, onSaved }: { arena: Arena; onClose: () => void; onSaved: () => void }) {
  const [ask, setAsk] = useState<{ body: Body; rides: Ride[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useAct();
  const save = (body: Body, cancelRides: boolean) => post(`/arenas/${arena.id}/closures`, { ...body, cancelRides });

  if (!ask) {
    return (
      <FormDialog title="Close this arena" onClose={onClose} onDone={() => undefined}
        fields={[{ name: 'from', label: 'From', type: 'datetime', required: true }, { name: 'to', label: 'To', type: 'datetime', required: true }, { name: 'reason', label: 'Reason', type: 'text', required: true, hint: 'Riders and coaches see this reason if a ride has to be cancelled.' }]}
        onSubmit={async (v) => {
          const body = { from: zonedToIso(String(v.from)), to: zonedToIso(String(v.to)), reason: v.reason };
          const found = await post<{ total: number; rides: Ride[] }>(`/arenas/${arena.id}/closures/preview`, body);
          if (found.rides.length) { setAsk({ body, rides: found.rides }); return; }
          await act(() => save(body, found.total > 0), 'Arena closure added').then((ok) => ok && onSaved());
        }} />
    );
  }

  const riders = ask.rides.flatMap((r) => r.riders);
  const paid = [...new Set(riders.filter((r) => r.paid).map((r) => r.name))];
  const call = [...new Set(riders.filter((r) => !r.emailed).map((r) => r.name))];
  const count = ask.rides.length;
  return (
    <Modal title={`Cancel ${count} ${count === 1 ? 'ride' : 'rides'}?`} onClose={onClose} wide>
      <p>Closing {arena.name} will cancel {count === 1 ? 'this ride' : 'these rides'}. The riders and coaches will be emailed, and package rides go back to the riders.</p>
      <Table rowKey={(r) => r.id} rows={ask.rides} cols={[
        { head: 'When', cell: (r) => fmtDateTime(r.startsAt), width: '1.2fr' }, { head: 'Ride', cell: (r) => <b>{r.title}</b> },
        { head: 'Coach', cell: (r) => r.coachName }, { head: 'Riders', cell: (r) => r.riders.map((x) => x.name).join(', ') || 'None', width: '1.6fr' },
      ]} />
      {paid.length > 0 && <p className="note">Already paid, so refund or credit them under Payments: {paid.join(', ')}.</p>}
      {call.length > 0 && <p className="note">No email on record, so please call them: {call.join(', ')}.</p>}
      <div className="form-actions">
        <Btn onClick={onClose}>Keep the rides</Btn>
        <Btn kind="danger" disabled={busy} onClick={() => { setBusy(true); void act(() => save(ask.body, true), `Arena closed and ${count} ${count === 1 ? 'ride' : 'rides'} cancelled`).then((ok) => (ok ? onSaved() : setBusy(false))); }}>OK, close and cancel</Btn>
      </div>
    </Modal>
  );
}
