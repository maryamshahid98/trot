import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { BOOKING_STATUS, PAY_WITH } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtDateTime, fmtDay, fmtTime, money, todayLocal } from '../lib/format';
import { ridesCovered, ridesFor } from '../lib/packageRides';
import type { SessionPackage } from '../lib/packageRides';
import type { RideType, Slot } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Load, Modal, Table } from '../ui/kit';
import { Select } from '../ui/Select';
import { RiderSearch } from './ClassDialog';

const DAYS = 14;
interface Pack { id: string; name: string; balance: number; status: string; defaultRideTypeId: string | null }
export interface Booked { results: { slotId: string; status: string; message: string | null; holdExpiresAt?: string | null; bookingId?: string; priceMinor?: number }[] }

/** Money taken at the desk while booking: the choice in the Payment list, and the method it records. */
const PAID_NOW: Record<string, { method: string; label: string }> = {
  'paid:cash': { method: 'cash', label: 'Payment done · Cash' },
  'paid:card': { method: 'card_at_desk', label: 'Payment done · Card' },
};

/** What to say about a booking that went through. An unpaid place is only kept for a while, so the time is named. */
function booked(r: Booked['results'][number]): string {
  if (r.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT || !r.holdExpiresAt) return 'Booked';
  const today = fmtDate(r.holdExpiresAt) === fmtDate(new Date().toISOString());
  return `Held until ${today ? fmtTime(r.holdExpiresAt) : fmtDateTime(r.holdExpiresAt)}. Take the payment now to keep it.`;
}
interface Line { slot: Slot; ok: boolean; text: string }

/**
 * Book a rider: the ride type first, then one or more open slots, then how it is paid. Opened from a rider's package ("Book sessions")
 * it pays from that package and takes no more slots than the package covers.
 */
export function BookSlots({ rider: given, pkg, slot, day, onClose, onDone }: { rider?: { id: string; fullName: string }; pkg?: SessionPackage; slot?: Slot; day?: string; onClose: () => void; onDone: () => void }) {
  const { branchId, currency } = useBranch();
  const { can } = useAuth();
  const [rider, setRider] = useState(given ?? null);
  const [openedAt] = useState(() => Date.now());
  const [from, setFrom] = useState(day ?? todayLocal());
  const [chosenType, setType] = useState('');
  const [picked, setPicked] = useState<Slot[]>(slot ? [slot] : []);
  const [pay, setPay] = useState<string>(pkg?.id ?? PAY_WITH.OFFICE);
  const [terminalRef, setTerminalRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Line[] | null>(null);
  const types = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const packs = useQuery<{ packages: Pack[] }>(rider && !pkg ? `/riders/${rider.id}/packages` : null);

  // A slot opened from the list already says which rides it takes.
  const rideOptions = ridesFor(types.data?.rideTypes ?? [], pkg).filter((t) => !slot || slot.rideTypes.some((x) => x.id === t.id));
  const rideTypeId = chosenType || (pkg && rideOptions.some((t) => t.id === pkg.defaultRideTypeId) ? pkg.defaultRideTypeId! : '');
  const slots = useQuery<{ slots: Slot[] }>(branchId && rideTypeId && !slot ? `/slots${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);

  if (!rider) return <RiderSearch onPick={setRider} onClose={onClose} />;

  const type = rideOptions.find((t) => t.id === rideTypeId);
  const most = pkg ? ridesCovered(pkg, type) : Number.POSITIVE_INFINITY;
  const offered = (s: Slot) => !s.blocked && s.booked < s.capacity && Date.parse(s.startsAt) > openedAt && s.rideTypes.some((t) => t.id === rideTypeId);
  const chosen = rideTypeId ? picked : [];
  const has = (s: Slot) => picked.some((x) => x.id === s.id);
  const toggle = (s: Slot) => setPicked((p) => (p.some((x) => x.id === s.id) ? p.filter((x) => x.id !== s.id) : p.length < most ? [...p, s] : p));

  const now = PAID_NOW[pay];
  const atDesk = pay === PAY_WITH.OFFICE || !!now;

  /** Records the money for one booking. If that fails the place is still held, and the reason is said. */
  async function take(x: Booked['results'][number]): Promise<{ ok: boolean; text: string }> {
    try {
      const paid = await post<{ receipt: { number: string } | null }>(`/bookings/${x.bookingId}/payment`, { method: now!.method, amountMinor: x.priceMinor, ...(now!.method === 'card_at_desk' && terminalRef.trim() ? { terminalRef: terminalRef.trim() } : {}) });
      return { ok: true, text: paid.receipt ? `Paid. Receipt ${paid.receipt.number}` : 'Booked' };
    } catch (e) { return { ok: false, text: `Payment not recorded: ${errorText(e)} ${booked(x)}` }; }
  }

  async function book() {
    setBusy(true);
    setError(null);
    const list = [...chosen].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    try {
      const r = await post<Booked>('/slots/bookings', { slotIds: list.map((s) => s.id), riderId: rider!.id, rideTypeId, ...(atDesk ? { payWith: PAY_WITH.OFFICE } : { payWith: PAY_WITH.PACKAGE, packageId: pay }) });
      const lines: Line[] = [];
      for (const x of r.results) {
        const line = x.status === 'failed' ? { ok: false, text: x.message ?? 'Not booked' }
          : now && x.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? await take(x)
            : { ok: true, text: booked(x) };
        lines.push({ slot: list.find((s) => s.id === x.slotId)!, ...line });
      }
      setOutcome(lines);
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  }

  const title = `${tr(pkg ? 'Book sessions' : 'Book')}: ${rider.fullName}`;
  if (outcome) {
    return (
      <Modal title={title} onClose={onDone} wide>
        <Table rowKey={(l) => l.slot.id} rows={outcome} cols={[
          { head: 'When', cell: (l) => `${fmtDay(l.slot.startsAt)}, ${fmtTime(l.slot.startsAt)}` }, { head: 'Arena', cell: (l) => l.slot.arenaName },
          { head: 'Result', width: '2fr', cell: (l) => <span className={l.ok ? '' : 'error'}>{tr(l.text)}</span> },
        ]} />
        <div className="form-actions"><Btn kind="primary" onClick={onDone}>Done</Btn></div>
      </Modal>
    );
  }

  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="form">
        {pkg && <p className="sub">{pkg.name} · {pkg.balance} {tr('rides left')}{type ? <> · {tr('Chosen')}: <b>{picked.length}</b> {tr('of')} {most}</> : null}</p>}
        <div className="field">
          <label htmlFor="bs-ride">{tr('Ride Type')} *</label>
          <Select id="bs-ride" value={rideTypeId} onChange={(e) => { setType(e.target.value); if (!slot) setPicked([]); }}>
            <option value="">{tr('Choose…')}</option>
            {rideOptions.map((t) => <option key={t.id} value={t.id}>{pkg ? `${t.name}${t.packageAdjust > 1 ? ` · ${t.packageAdjust} ${tr('rides each')}` : ''}` : `${t.name} · ${money(t.finalPriceMinor, currency)}`}</option>)}
          </Select>
        </div>
        {!pkg && (
          <div className="field">
            <label htmlFor="bs-pay">{tr('Payment')}</label>
            <Select id="bs-pay" value={pay} onChange={(e) => setPay(e.target.value)}>
              <option value={PAY_WITH.OFFICE}>{type ? `${tr('Pay at the office')} · ${money(type.finalPriceMinor, currency)}` : tr('Pay at the office')}</option>
              {can('POST /bookings/:/payment') && Object.entries(PAID_NOW).map(([value, p]) => <option key={value} value={value}>{tr(p.label)}</option>)}
              {(packs.data?.packages ?? []).filter((p) => p.status === 'active').map((p) => <option key={p.id} value={p.id}>{`${p.name} (${p.balance} ${tr('rides left')})`}</option>)}
            </Select>
          </div>
        )}
        {now?.method === 'card_at_desk' && (
          <div className="field">
            <label htmlFor="bs-ref">{tr('Card terminal reference (optional)')}</label>
            <input id="bs-ref" value={terminalRef} onChange={(e) => setTerminalRef(e.target.value)} />
          </div>
        )}
        {!slot && rideTypeId && (
          <>
            <div className="actions">
              <Btn small disabled={from <= todayLocal()} onClick={() => setFrom(addDays(from, -DAYS) < todayLocal() ? todayLocal() : addDays(from, -DAYS))}>‹ Earlier</Btn>
              <span className="sub">{fmtDate(dayStartIso(from))} – {fmtDate(dayStartIso(addDays(from, DAYS - 1)))}</span>
              <Btn small onClick={() => setFrom(addDays(from, DAYS))}>Later ›</Btn>
            </div>
            <Load q={slots}>{(d) => (
              <Table rowKey={(s) => s.id} rows={d.slots.filter(offered)} empty="No open slot takes this ride in these dates. Add slots first, or look later." onRow={toggle} cols={[
                { head: '', width: '0.3fr', cell: (s) => <input type="checkbox" onChange={() => toggle(s)} checked={has(s)} disabled={!has(s) && picked.length >= most} aria-label={`${fmtDay(s.startsAt)} ${fmtTime(s.startsAt)}`} /> },
                { head: 'Date', cell: (s) => fmtDay(s.startsAt) }, { head: 'Time', cell: (s) => `${fmtTime(s.startsAt)}–${fmtTime(s.endsAt)}` },
                { head: 'Arena', cell: (s) => s.arenaName }, { head: 'Coach', cell: (s) => s.coachName }, { head: 'Places left', cell: (s) => s.capacity - s.booked, width: '0.6fr' },
              ]} />
            )}</Load>
          </>
        )}
        <p className="sub">{tr('A suitable horse is set aside for each booking.')}</p>
        <div className="sticky-foot">
          {now && type && chosen.length > 0 && <div className="note">{tr('Take now')}: <b>{money(type.finalPriceMinor * chosen.length, currency)}</b>. {tr('A receipt is issued for each ride.')}</div>}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" disabled={busy || !chosen.length || chosen.length > most} onClick={() => void book()}>{busy ? 'Booking…' : chosen.length > 1 ? `Book ${chosen.length} sessions` : 'Book'}</Btn>
          </div>
        </div>
      </div>
    </Modal>
    );
  }
  