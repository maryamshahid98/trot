import { useState } from 'react';
import { api, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { CANCEL_CAUSES_CLASS } from '../constants';
import { tr } from '../i18n';
import { fmtDateTime, fmtTime, isoToLocalInput, zonedToIso } from '../lib/format';
import type { Occurrence, Slot } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Confirm, Modal, useToast } from '../ui/kit';
import { opts, useArenas, useStaff } from '../ui/pickers';
import { BookSlots } from './BookSlots';
import { ClassDialog } from './ClassDialog';

type Sub = 'book' | 'change' | 'cancel' | 'close' | null;

/** One slot: booking into it, changing or cancelling it, and for each ride booked in it the riders, attendance and horses. */
export function SlotDialog({ slot, rides, onClose, onChanged }: { slot: Slot; rides: Occurrence[]; onClose: () => void; onChanged: () => void }) {
  const { can } = useAuth();
  const [sub, setSub] = useState<Sub>(null);
  const [openedAt] = useState(() => Date.now());
  // Bumped after a change here, so the ride lists below read again.
  const [version, setVersion] = useState(0);
  const started = openedAt >= Date.parse(slot.startsAt);
  const booked = rides.filter((r) => r.booked > 0 || openedAt >= Date.parse(r.startsAt));
  const refresh = () => { setSub(null); setVersion((v) => v + 1); onChanged(); };
  const gone = () => { onChanged(); onClose(); };
  const title = `${tr('Slot')} ${fmtTime(slot.startsAt)} – ${fmtTime(slot.endsAt)}`;

  return (
    <Modal title={title} onClose={onClose} wide>
      <p className="sub">{fmtDateTime(slot.startsAt)} · {slot.arenaName}{slot.outdoor ? ` (${tr('outdoor')})` : ''} · {slot.coachName} · {Math.max(0, slot.capacity - slot.booked)} {tr('of')} {slot.capacity} {tr('places free')}</p>
      {slot.blocked && <p className="note">{tr(slot.blocked)}</p>}
      {slot.outsideTimings && <p className="note">{tr('The arena’s timings no longer include this time. Move or cancel the bookings, or keep the slot as a one-off.')}</p>}
      <div className="actions" style={{ padding: '8px 0 12px' }}>
        <span style={{ flex: 1 }} />
        {can('PATCH /slots/:') && !started && <Btn onClick={() => setSub('change')}>Change time, place or coach</Btn>}
        {can('DELETE /slots/:') && !started && slot.booked === 0 && <Btn kind="danger" onClick={() => setSub('close')}>Close slot</Btn>}
        {can('POST /slots/:/cancel') && !started && slot.booked > 0 && <Btn kind="danger" onClick={() => setSub('cancel')}>Cancel slot</Btn>}
        {can('POST /slots/:/bookings') && !started && !slot.blocked && slot.booked < slot.capacity && <Btn kind="primary" onClick={() => setSub('book')}>Book rider</Btn>}
      </div>

      {!booked.length && <div className="empty">{tr('No riders booked into this slot yet.')}</div>}
      {booked.map((r) => <ClassDialog key={`${r.id}-${r.booked}-${version}`} inSlot occ={r} onClose={() => undefined} onChanged={onChanged} />)}

      {sub === 'book' && <BookSlots slot={slot} onClose={() => setSub(null)} onDone={refresh} />}
      {sub === 'change' && <ChangeSlot slot={slot} onClose={() => setSub(null)} onDone={refresh} />}
      {sub === 'close' && <Confirm done="Slot closed" title="Close this slot?" text={`${fmtTime(slot.startsAt)} · ${slot.arenaName}`} danger onClose={() => setSub(null)} onDone={gone} action={() => api('DELETE', `/slots/${slot.id}`)} />}
      {sub === 'cancel' && (
        <FormDialog done="Slot cancelled" title="Cancel this slot" submit="Cancel slot" onClose={() => setSub(null)} onDone={gone} initial={{ cause: 'club' }}
          fields={[{ name: 'cause', label: 'Why', type: 'select', required: true, options: opts(CANCEL_CAUSES_CLASS) }, { name: 'reason', label: 'Reason', type: 'text', required: true, hint: 'Every booking in this slot is cancelled, package rides go back, and the slot is closed. Money already paid must be refunded or credited on each receipt.' }]}
          onSubmit={(v) => post(`/slots/${slot.id}/cancel`, { cause: v.cause, reason: v.reason })} />
      )}
    </Modal>
  );
}

function ChangeSlot({ slot, onClose, onDone }: { slot: Slot; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const arenas = useArenas();
  const coaches = useStaff('coach');
  const local = isoToLocalInput(slot.startsAt);
  return (
    <FormDialog title="Change slot" submit="Save changes" onClose={onClose} onDone={onDone}
      initial={{ date: local.slice(0, 10), time: local.slice(11, 16), arenaId: slot.arenaId, coachId: slot.coachId, capacity: String(slot.capacity) }}
      fields={[
        { name: 'date', label: 'Date', type: 'date', required: true },
        { name: 'time', label: 'Starts', type: 'time', required: true, hint: 'The slot keeps its length. If any rider or horse cannot come then, nothing changes.' },
        ...(slot.outdoor ? [] : [{ name: 'arenaId', label: 'Arena', type: 'select' as const, required: true, options: arenas.options }]),
        { name: 'coachId', label: 'Coach', type: 'select', required: true, options: coaches.nameOptions },
        { name: 'capacity', label: 'Capacity (riders)', type: 'number', required: true, min: 1 },
      ]}
      onSubmit={async (v) => {
        const startsAt = zonedToIso(`${v.date}T${v.time}`);
        const r = await api<{ ridersTold: number }>('PATCH', `/slots/${slot.id}`, {
          ...(`${v.date}T${v.time}` === local.slice(0, 16) ? {} : { startsAt }),
          ...(slot.outdoor || v.arenaId === slot.arenaId ? {} : { arenaId: v.arenaId }),
          ...(v.coachId === slot.coachId ? {} : { coachId: v.coachId }),
          ...(Number(v.capacity) === slot.capacity ? {} : { capacity: Number(v.capacity) }),
        });
        toast(r.ridersTold ? `Slot changed. ${r.ridersTold} riders will be told.` : 'Slot changed');
      }} />
  );
}
