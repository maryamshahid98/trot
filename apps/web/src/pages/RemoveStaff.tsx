import { useState } from 'react';
import { api, post } from '../api/client';
import { CANCEL_CAUSES_CLASS } from '../constants';
import { tr } from '../i18n';
import { fmtDateTime } from '../lib/format';
import { errorText, useQuery } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Load, Modal, Table, useToast } from '../ui/kit';
import { opts, useStaff } from '../ui/pickers';
import { Select } from '../ui/Select';

interface Item { id: string; inSlot: boolean; title: string; arenaName: string | null; startsAt: number; endsAt: number; booked: number; coachIds: string[] }
interface Person { id: string; fullName: string; role: string }

/**
 * Removing a staff member. A coach who still has sessions ahead cannot be removed yet: the sessions are listed here, and each one is given
 * to another coach or cancelled. Moving and cancelling use the same actions as the schedule, so every check and every message to riders is the same.
 */
export function RemoveStaffDialog({ person, onClose, onDone }: { person: Person; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const isCoach = person.role === 'coach';
  const left = useQuery<{ items: Item[]; more?: boolean; arenas: { name: string; alone: boolean }[] }>(isCoach ? `/accounts/${person.id}/upcoming` : null);
  const coaches = useStaff('coach');
  const names = new Map((coaches.data?.staff ?? []).map((s) => [s.id, s.fullName]));
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<Item | null>(null);
  const [reason, setReason] = useState('');
  const [removing, setRemoving] = useState(false);
  const stillAhead = isCoach ? (left.data?.items.length ?? 1) : 0;

  async function move(item: Item) {
    setBusy(item.id);
    setError(null);
    try {
      await api('PATCH', `${item.inSlot ? '/slots' : '/schedule'}/${item.id}`, { coachId: chosen[item.id] });
      toast(tr('Given to the other coach'));
      left.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    setRemoving(true);
    setError(null);
    try {
      await post(`/accounts/${person.id}/remove`, reason.trim() ? { reason: reason.trim() } : {});
      toast(tr('Staff member removed'));
      onDone();
    } catch (e) {
      setError(errorText(e));
      setRemoving(false);
    }
  }

  return (
    <Modal title={`${tr('Remove')}: ${person.fullName}`} onClose={onClose} wide>
      <div className="form">
        <p className="sub">{tr('They can no longer sign in and disappear from the lists. Their history stays, and you can restore them.')}</p>
        {isCoach && (
          <Load q={left}>{(d) => (d.items.length ? (
            <>
              <div className="note" role="alert">{`${d.items.length}${d.more ? '+' : ''} ${tr('sessions are still ahead for this coach. Give each one to another coach, or cancel it. Then you can remove them.')}`}</div>
              <Table rowKey={(i) => i.id} rows={d.items} cols={[
                { head: 'When', cell: (i) => <span className="nowrap">{fmtDateTime(i.startsAt)}</span>, width: '1.2fr' },
                { head: 'Session', cell: (i) => <span><b>{i.title}</b>{i.arenaName ? <><br /><span className="sub">{i.arenaName}</span></> : null}</span>, width: '1.2fr' },
                { head: 'Riders booked', cell: (i) => i.booked, width: '0.6fr' },
                { head: '', right: true, width: '2.6fr', cell: (i) => (
                  <span className="actions">
                    {i.coachIds.length ? (
                      <>
                        <Select aria-label={`${tr('Another coach')}: ${i.title}`} value={chosen[i.id] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [i.id]: e.target.value }))}>
                          <option value="">{tr('Another coach')}</option>
                          {i.coachIds.map((id) => <option key={id} value={id}>{names.get(id) ?? id}</option>)}
                        </Select>
                        <Btn small kind="primary" disabled={!chosen[i.id] || busy === i.id} onClick={() => void move(i)}>{tr('Move')}</Btn>
                      </>
                    ) : <span className="sub">{tr('No other coach is free for this arena at this time')}</span>}
                    <Btn small kind="danger" onClick={() => setCancelling(i)}>{tr('Cancel session')}</Btn>
                  </span>
                ) },
              ]} />
              <p className="sub">{tr('Riders are told when a session is cancelled. They are not told when only the coach changes.')}</p>
            </>
          ) : <div className="note">{tr('No sessions ahead. You can remove them now.')}</div>)}</Load>
        )}
        {isCoach && !!left.data?.arenas.length && (
          <p className="sub">{`${tr('They will also be taken off these arenas')}: ${left.data.arenas.map((a) => (a.alone ? `${a.name} (${tr('no other coach')})` : a.name)).join(', ')}. ${left.data.arenas.some((a) => a.alone) ? tr('An arena with no coach accepts any coach until you choose one.') : ''}`}</p>
        )}
        <div className="field">
          <label htmlFor="remove-reason">{tr('Reason')}</label>
          <input id="remove-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr('For example: left the club')} />
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>{tr('Keep them')}</Btn>
          <Btn kind="danger" disabled={removing || stillAhead > 0} onClick={() => void remove()}>{tr('Remove')}</Btn>
        </div>
      </div>
      {cancelling && (
        <FormDialog title={`${tr('Cancel session')}: ${cancelling.title}`} submit="Cancel session" onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); left.reload(); }}
          initial={{ cause: 'club' }} fields={[
            { name: 'cause', label: 'Why', type: 'select', required: true, options: opts(CANCEL_CAUSES_CLASS) },
            { name: 'reason', label: 'Reason', type: 'text', required: true, hint: cancelling.booked ? `${cancelling.booked} riders are booked. Their bookings are cancelled, and money already paid must be refunded or credited on each receipt.` : 'No rider is booked in this session.' },
          ]}
          onSubmit={(v) => post(`${cancelling.inSlot ? '/slots' : '/schedule'}/${cancelling.id}/cancel`, { cause: v.cause, reason: v.reason })} />
      )}
    </Modal>
  );
}
