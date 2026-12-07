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
import { DateSlots } from './BookingCalendar';

export interface Changeable { slotId?: string | null; rideTypeId?: string | null; riderId?: string; id: string; seriesId: string | null; title: string; startsAt: string; riderName: string }
interface Move { bookingId: string; fromStartsAt: string; toStartsAt: string | null; ok: boolean; reasons: { message: string }[] }
const DAYS = 28;

/** "Only this date, or all of them?" Shown for dates booked together, saying how many are still to come. */
export function ScopeChoice({ seriesId, value, onChange }: { seriesId: string; value: 'one' | 'all'; onChange: (v: 'one' | 'all') => void }) {
  const q = useQuery<{ bookings: { status: string; startsAt: string }[] }>(`/bookings/series/${seriesId}`);
  const [openedAt] = useState(() => Date.now());
  const coming = q.data?.bookings.filter((b) => b.status !== 'cancelled' && Date.parse(b.startsAt) > openedAt).length;
  return (
    <div className="field">
      <label htmlFor="scope">{tr('Which dates?')}</label>
      <Select id="scope" value={value} onChange={(e) => onChange(e.target.value as 'one' | 'all')}>
        <option value="one">{tr('Only this date')}</option>
        <option value="all">{tr('All upcoming dates booked together')}{coming ? ` (${coming})` : ''}</option>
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
  const [target, setTarget] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await post(`/slots/${target!.id}/moves`, { bookingId: booking.id });
      toast('Booking moved');
      onDone();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }

  return (
    <Modal title="Reschedule" onClose={onClose} wide>
      <div className="form">
        <p className="sub">{booking.riderName} · {booking.title} · {fmtDateTime(booking.startsAt)}</p>
        {branchId && booking.rideTypeId && booking.riderId ? (
          <DateSlots branchId={branchId} rideTypeId={booking.rideTypeId} riderId={booking.riderId} hide={booking.slotId} full={false}
            picked={target ? [target] : []} onToggle={(s) => setTarget((t) => (t?.id === s.id ? null : s))} />
        ) : <div className="note">{tr('This booking cannot be moved here.')}</div>}
        {target && <p className="sub">{tr('New time')}: <b>{fmtDateTime(target.startsAt)}</b> · {target.arenaName}</p>}
        {booking.seriesId && <span className="hint">{tr('Only this date moves.')}</span>}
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
        {booking.seriesId && <ScopeChoice seriesId={booking.seriesId} value={scope} onChange={(v) => { setScope(v); setMoves(null); }} />}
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
