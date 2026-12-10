import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { BOOKING_STATUS, PAY_WITH } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { fmtDate, fmtDateTime, fmtDay, fmtTime, money } from '../lib/format';
import { ridesCovered, ridesFor, tooFewRides } from '../lib/packageRides';
import type { SessionPackage } from '../lib/packageRides';
import type { RideType, Slot } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Modal, Table } from '../ui/kit';
import { Select } from '../ui/Select';
import { DateSlots } from './BookingCalendar';
import { RiderSearch } from './ClassDialog';

interface Pack { id: string; name: string; balance: number; status: string; defaultRideTypeId: string | null; validUntil: string | null; purchasedAt: string }
export interface Booked { results: { slotId: string; status: string; message: string | null; holdExpiresAt?: string | null; bookingId?: string; priceMinor?: number; payWith?: string; arenaName?: string }[] }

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
interface Line { slot: Slot; ok: boolean; text: string; arenaName?: string }

/**
 * Book a rider: the ride type first, then one or more open slots, then how it is paid. Opened from a rider's package ("Book sessions")
 * it pays from that package and takes no more slots than the package covers.
 */
export function BookSlots({ rider: given, pkg, slot, onClose, onDone }: { rider?: { id: string; fullName: string }; pkg?: SessionPackage; slot?: Slot; onClose: () => void; onDone: () => void }) {
  const { branchId, currency } = useBranch();
  const { can, user } = useAuth();
  const family = user?.role === 'customer';
  const [rider, setRider] = useState(given ?? null);
  const [chosenType, setType] = useState('');
  const [picked, setPicked] = useState<Slot[]>(slot ? [slot] : []);
  // Empty until staff choose: the package is then picked for them when it has enough rides.
  const [chosenPay, setPay] = useState<string>(pkg?.id ?? '');
  const [rest, setRest] = useState<string>(PAY_WITH.OFFICE);
  const [terminalRef, setTerminalRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Line[] | null>(null);
  const types = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const packs = useQuery<{ packages: Pack[] }>(rider && !pkg ? `/riders/${rider.id}/packages` : null);

  // A slot opened from the list already says which rides it takes.
  const rideOptions = ridesFor(types.data?.rideTypes ?? [], pkg).filter((t) => !slot || slot.rideTypes.some((x) => x.id === t.id));
  const rideTypeId = chosenType || (pkg && rideOptions.some((t) => t.id === pkg.defaultRideTypeId) ? pkg.defaultRideTypeId! : '');

  if (!rider) return <RiderSearch onPick={setRider} onClose={onClose} />;

  const type = rideOptions.find((t) => t.id === rideTypeId);
  const most = pkg ? ridesCovered(pkg, type) : Number.POSITIVE_INFINITY;
  const chosen = rideTypeId ? picked : [];
  const toggle = (s: Slot) => setPicked((p) => (p.some((x) => x.id === s.id) ? p.filter((x) => x.id !== s.id) : p.length < most ? [...p, s] : p));

  // The rider's packages that pay for this ride, the one that runs out first coming first.
  const firstAt = chosen.map((s) => s.startsAt).sort()[0];
  const owned = (packs.data?.packages ?? [])
    .filter((p) => p.status === 'active' && (!type || ridesFor(types.data?.rideTypes ?? [], p).some((t) => t.id === type.id)) && (!p.validUntil || !firstAt || p.validUntil >= firstAt))
    .sort((a, b) => (a.validUntil ?? '9999').localeCompare(b.validUntil ?? '9999') || a.purchasedAt.localeCompare(b.purchasedAt));
  const auto = type ? owned.find((p) => ridesCovered(p, type) > 0)?.id : undefined;
  const pay = chosenPay || auto || PAY_WITH.OFFICE;
  const pack = pkg ? undefined : owned.find((p) => p.id === pay);
  const fromPack = pack ? Math.min(chosen.length, ridesCovered(pack, type)) : 0;
  // Slots the package does not stretch to are paid for like any single ride.
  const toPay = pack ? chosen.length - fromPack : 0;
  const method = pack ? rest : pay;
  const now = PAID_NOW[method];
  const atDesk = !pkg && !pack;
  const short = !pkg && !chosenPay && !auto && type ? owned.find((p) => p.balance > 0) : undefined;
  const checking = !pkg && !packs.data && !packs.error;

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
      const r = await post<Booked>('/slots/bookings', { slotIds: list.map((s) => s.id), riderId: rider!.id, rideTypeId, ...(atDesk ? { payWith: PAY_WITH.OFFICE } : { payWith: PAY_WITH.PACKAGE, packageId: pay, ...(pkg ? {} : { elsePayAtOffice: true }) }) });
      const lines: Line[] = [];
      for (const x of r.results) {
        const line = x.status === 'failed' ? { ok: false, text: x.message ?? 'Not booked' }
          : now && x.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? await take(x)
            : family && x.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? { ok: true, text: 'Booked. Pay at the office when you come.' }
            : { ok: true, text: x.payWith === PAY_WITH.PACKAGE && type ? `Booked. ${type.packageAdjust} ${type.packageAdjust === 1 ? 'ride' : 'rides'} taken from the package` : booked(x) };
        lines.push({ slot: list.find((s) => s.id === x.slotId)!, arenaName: x.arenaName, ...line });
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
          { head: 'When', cell: (l) => `${fmtDay(l.slot.startsAt)}, ${fmtTime(l.slot.startsAt)}` }, { head: 'Arena', cell: (l) => l.arenaName ?? '—' },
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
              {owned.map((p) => <option key={p.id} value={p.id}>{`${p.name} (${p.balance} ${tr('rides left')})`}</option>)}
            </Select>
          </div>
        )}
        {toPay > 0 && (
          <div className="field">
            <label htmlFor="bs-rest">{tr('Payment for what the package does not cover')}</label>
            <Select id="bs-rest" value={rest} onChange={(e) => setRest(e.target.value)}>
              <option value={PAY_WITH.OFFICE}>{tr('Pay at the office')}</option>
              {can('POST /bookings/:/payment') && Object.entries(PAID_NOW).map(([value, p]) => <option key={value} value={value}>{tr(p.label)}</option>)}
            </Select>
          </div>
        )}
        {now?.method === 'card_at_desk' && (
          <div className="field">
            <label htmlFor="bs-ref">{tr('Card terminal reference (optional)')}</label>
            <input id="bs-ref" value={terminalRef} onChange={(e) => setTerminalRef(e.target.value)} />
          </div>
        )}
        {pkg && type && most === 0 && <div className="note" role="alert">{tooFewRides(types.data?.rideTypes ?? [], pkg, type, family)}</div>}
        {!slot && rideTypeId && most > 0 && branchId && <DateSlots key={rideTypeId} branchId={branchId} rideTypeId={rideTypeId} riderId={rider.id} picked={chosen} full={chosen.length >= most} onToggle={toggle} />}
        {!slot && chosen.length > 0 && (
          <div className="bcal-chosen" role="group" aria-label={tr('Chosen')}>
            <span className="sub">{tr('Chosen')}:</span>
            {[...chosen].sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map((s) => (
              <Btn key={s.id} small label={`${tr('Remove')} ${fmtDay(s.startsAt)} ${fmtTime(s.startsAt)}`} onClick={() => toggle(s)}>{fmtDay(s.startsAt)} {fmtTime(s.startsAt)} ×</Btn>
            ))}
          </div>
        )}
        <p className="sub">{tr('A suitable horse is set aside for each booking.')}</p>
        <div className="sticky-foot">
          {pack && type && chosen.length > 0 && (
            <div className="note" role="status">
              {fromPack > 0 && <><b>{fromPack * type.packageAdjust}</b> {tr(fromPack * type.packageAdjust === 1 ? 'ride' : 'rides')} {tr('from')} {pack.name}, <b>{pack.balance - fromPack * type.packageAdjust}</b> {tr('left')}. </>}
              {toPay > 0 && <>{toPay} {tr(toPay === 1 ? 'booking to pay' : 'bookings to pay')}: <b>{money(type.finalPriceMinor * toPay, currency)}</b>.{fromPack === 0 ? ` ${tr('The package does not have enough rides.')}` : ''}</>}
            </div>
          )}
          {short && type && !family && <div className="note" role="status">{short.name}: {short.balance} {tr('left')}. {tr('This ride takes')} {type.packageAdjust}, {tr('so it has to be paid.')}</div>}
          {short && type && family && <div className="note" role="alert">{type.name} takes {type.packageAdjust} rides from your package for each session, but {short.balance === 1 ? 'only 1 is' : `only ${short.balance} are`} left in {short.name}. You can still book and pay at the office when you come, choose a ride that takes fewer, or ask the club for a new package.</div>}
          {now && type && (pack ? toPay : chosen.length) > 0 && <div className="note">{tr('Take now')}: <b>{money(type.finalPriceMinor * (pack ? toPay : chosen.length), currency)}</b>. {tr('A receipt is issued for each ride.')}</div>}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={onClose}>Cancel</Btn>
            <Btn kind="primary" disabled={busy || checking || !chosen.length || chosen.length > most} onClick={() => void book()}>{busy ? 'Booking…' : chosen.length > 1 ? `Book ${chosen.length} sessions` : 'Book'}</Btn>
          </div>
        </div>
      </div>
    </Modal>
    );
  }
  