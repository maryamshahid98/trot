import { DateField } from '../ui/DateField';
import { Select } from '../ui/Select';
import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDateTime, todayLocal } from '../lib/format';
import { errorText, qs, useQuery } from '../lib/useApi';
import type { Occurrence, Slot } from '../lib/types';
import { Badge, Btn, Load, Modal, useToast } from '../ui/kit';

export interface Changeable { slotId?: string | null; rideTypeId?: string | null; id: string; seriesId: string | null; title: string; startsAt: string; riderName: string }
interface Move { bookingId: string; fromStartsAt: string; toStartsAt: string | null; ok: boolean; reasons: { message: string }[] }
const DAYS = 28;

/** "Only this date, or all of them?" Shown only for a weekly booking. */
export function ScopeChoice({ value, onChange }: { value: 'one' | 'all'; onChange: (v: 'one' | 'all') => void }) {
  return (
    <div className="field">
      <label htmlFor="scope">{tr('Which dates?')}</label>
      <Select id="scope" value={value} onChange={(e) => onChange(e.target.value as 'one' | 'all')}>
        <option value="one">{tr('Only this date')}</option>
        <option value="all">{tr('All upcoming dates of this weekly booking')}</option>
      </Select>
    </div>
  );
}

/** Moves a booking to another date or time. Staff moving a booking made in a slot choose another slot. */
export function RescheduleDialog(props: { booking: Changeable; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  return props.booking.slotId && can('POST /slots/:/moves') ? <MoveToSlot {...props} /> : <MoveToDate {...props} />;
}

function MoveToSlot({ booking, onClose, onDone }: { booking: Changeable; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { branchId } = useBranch();
  const [openedAt] = useState(() => Date.now());
  const [from, setFrom] = useState(todayLocal());
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery<{ slots: Slot[] }>(branchId ? `/slots${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await post(`/slots/${target}/moves`, { bookingId: booking.id });
      toast('Booking moved');
      onDone();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }

  return (
    <Modal title="Reschedule" onClose={onClose}>
      <div className="form">
        <p className="sub">{booking.riderName} · {booking.title} · {fmtDateTime(booking.startsAt)}</p>
        <div className="field">
          <label htmlFor="rs-from">{tr('Look from')}</label>
          <DateField id="rs-from" type="date" min={todayLocal()} value={from} onChange={(e) => { if (e.target.value) { setFrom(e.target.value); setTarget(''); } }} />
        </div>
        <Load q={q}>{(d) => {
          const open = d.slots.filter((s) => s.id !== booking.slotId && !s.blocked && s.booked < s.capacity && Date.parse(s.startsAt) > openedAt && s.rideTypes.some((t) => t.id === booking.rideTypeId));
          return (
            <div className="field">
              <label htmlFor="rs-to">{tr('New slot')}</label>
              <Select id="rs-to" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">{tr(open.length ? 'Choose…' : 'No other slot takes this ride in these 4 weeks')}</option>
                {open.map((s) => <option key={s.id} value={s.id}>{`${fmtDateTime(s.startsAt)} · ${s.arenaName} · ${s.capacity - s.booked} free`}</option>)}
              </Select>
              {booking.seriesId && <span className="hint">{tr('Only this date moves.')}</span>}
            </div>
          );
        }}</Load>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Keep as it is</Btn>
          <Btn kind="primary" disabled={busy || !target} onClick={() => void go()}>Move booking</Btn>
        </div>
      </div>
    </Modal>
  );
}

function MoveToDate({ booking, onClose, onDone }: { booking: Changeable; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { branchId } = useBranch();
  const [openedAt] = useState(() => Date.now());
  const [from, setFrom] = useState(todayLocal());
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const [target, setTarget] = useState('');
  const [moves, setMoves] = useState<Move[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);

  async function go(apply: boolean) {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ moves: Move[]; moved: number }>(`/bookings/${booking.id}/reschedule${apply ? '' : '/preview'}`, { occurrenceId: target, scope });
      if (!apply) setMoves(r.moves);
      else {
        const left = r.moves.length - r.moved;
        toast(`${r.moved} moved${left ? `, ${left} stayed on the old date` : ''}`, left > 0);
        onDone();
      }
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal title="Reschedule" onClose={onClose}>
      <div className="form">
        <p className="sub">{booking.riderName} · {booking.title} · {fmtDateTime(booking.startsAt)}</p>
        {booking.seriesId && <ScopeChoice value={scope} onChange={(v) => { setScope(v); setMoves(null); }} />}
        <div className="field">
          <label htmlFor="rs-from">{tr('Look from')}</label>
          <DateField id="rs-from" type="date" min={todayLocal()} value={from} onChange={(e) => { if (e.target.value) { setFrom(e.target.value); setTarget(''); setMoves(null); } }} />
        </div>
        <Load q={q}>{(list) => {
          const open = list.filter((o) => o.title === booking.title && Date.parse(o.startsAt) > openedAt && o.startsAt !== booking.startsAt);
          return (
            <div className="field">
              <label htmlFor="rs-to">{tr('New date and time')}</label>
              <Select id="rs-to" value={target} onChange={(e) => { setTarget(e.target.value); setMoves(null); }}>
                <option value="">{tr(open.length ? 'Choose…' : 'No other dates in these 4 weeks')}</option>
                {open.map((o) => <option key={o.id} value={o.id}>{`${fmtDateTime(o.startsAt)} · ${o.arenaName} · ${Math.max(0, (o.places ?? o.capacity) - o.booked)} free`}</option>)}
              </Select>
              {scope === 'all' && <span className="hint">{tr('The other dates move by the same number of days, to the same time.')}</span>}
            </div>
          );
        }}</Load>
        {moves?.map((m) => (
          <div className="note" key={m.bookingId}>
            <b>{fmtDateTime(m.fromStartsAt)}</b> → {m.toStartsAt ? fmtDateTime(m.toStartsAt) : '—'} <Badge value={m.ok ? 'Can move' : 'Stays'} />
            {!m.ok && <><br />{m.reasons.map((r) => r.message).join(' ')}</>}
          </div>
        ))}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Keep as it is</Btn>
          {!moves ? <Btn kind="primary" disabled={busy || !target} onClick={() => void go(false)}>Check</Btn>
            : <Btn kind="primary" disabled={busy || !moves.some((m) => m.ok)} onClick={() => void go(true)}>{`${tr('Move')} ${moves.filter((m) => m.ok).length}`}</Btn>}
        </div>
      </div>
    </Modal>
  );
}
