import { useState } from 'react';
import { fetchFile, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { BOOKING_STATUS, PAY_WITH, SHOW } from '../constants';
import { tr } from '../i18n';
import { attendanceOf } from '../lib/attendance';
import { useBranch } from '../lib/branch';
import { fmtDate, fmtDateTime, fmtDay, fmtTime, label, money } from '../lib/format';
import { includedRide } from '../lib/packageRides';
import type { RideType } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { BookSlots } from '../pages/BookSlots';
import { PlanBooking } from '../pages/PlanBooking';
import { RescheduleDialog, ScopeChoice } from '../pages/Reschedule';
import { PackCounts } from '../ui/PackCounts';
import { Badge, Btn, Card, Load, Modal, More, PageHead, Table, Tabs, useAct, useToast } from '../ui/kit';

interface Booking {
  id: string; number: string; status: string; attendance: string | null; payWith: string; holdExpiresAt: string | null; riderId: string; riderName: string; title: string;
  startsAt: string; endsAt: string; seriesId: string | null; weekly: boolean; slotId: string | null; rideTypeId: string | null; rideType: string; arenaName: string | null; packageNumber: string | null;
  payAtSession: boolean; inReview: boolean; reviewNote: string | null; priceMinor: number; receiptNumber: string | null;
}
interface Wait { id: string; status: string; offerExpiresAt: string | null; riderName: string; title: string; startsAt: string }

/** Saves a calendar file; opening it adds the dates to Google, Apple or Outlook calendar. */
async function addToCalendar(bookingId?: string) {
  const { blob } = await fetchFile(`/bookings/calendar.ics${bookingId ? `?bookingIds=${bookingId}` : ''}`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'bookings.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

interface Mine { id: string; fullName: string }
interface Pack {
  id: string; number: string; name: string; balance: number; status: string; purchasedAt: string; validUntil: string | null; defaultRideTypeId: string | null;
  totalMinor: number; paidMinor: number; dueMinor: number; booked: number; used: number;
}

/** One rider's active packages, as the cards the club sees: what is left, what it pays for and what is owed. */
function RiderPackages({ rider, rideTypes, onPlan }: { rider: Mine; rideTypes: RideType[]; onPlan?: (pkg: Pack) => void }) {
  const { currency } = useBranch();
  const q = useQuery<{ packages: Pack[] }>(`/riders/${rider.id}/packages`);
  return <>{(q.data?.packages ?? []).filter((p) => p.status === 'active').map((k) => (
    <article className="pack" key={k.id}>
      <header className="pack-head">
        <div>
          <div className="pack-name"><h3 className="card-title">{k.name}</h3><span className="sub">{rider.fullName}</span></div>
          <div className="sub">{tr('Rider PackageID')}: {k.number} · {k.validUntil ? `${tr('Valid until')} ${fmtDate(k.validUntil)}` : tr('No expiry')}</div>
        </div>
        <PackCounts left={k.balance} booked={k.booked} used={k.used} />
      </header>
      {rideTypes.length > 0 && (
        <div className="pack-use">
          <span className="sub">{tr('Pays for')}</span>
          <span className="pack-ride">{includedRide(rideTypes, k)?.name ?? tr('All rides')}{(includedRide(rideTypes, k)?.packageAdjust ?? 1) > 1 && <b>{includedRide(rideTypes, k)!.packageAdjust} {tr('rides')}</b>}</span>
        </div>
      )}
      <div className="sub">{tr('Total Amt')}: {money(k.totalMinor, currency)} · {k.dueMinor > 0 ? <b className="pack-due">{tr('Balance due')}: {money(k.dueMinor, currency)}</b> : tr('Paid')}</div>
      {onPlan && k.balance > 0 && <div className="actions"><Btn small kind="primary" onClick={() => onPlan(k)}>Weekly plan</Btn></div>}
    </article>
  ))}</>;
}

/** Cancelling asks which dates when the booking is a weekly one. */
function CancelDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [scope, setScope] = useState<'one' | 'all'>('one');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ results?: unknown[]; cancelled?: number }>(`/bookings/${booking.id}/cancel`, { scope });
      toast(r.results ? `${r.cancelled} of ${r.results.length} dates cancelled` : 'Booking cancelled', !!r.results && r.cancelled !== r.results.length);
      onDone();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }
  // A booking paid with money shows nothing here.
  const note = booking.payWith === PAY_WITH.PACKAGE ? 'Your ride goes back to your package.' : booking.receiptNumber ? null : 'Nothing was paid, so there is nothing to refund.';
  return (
    <Modal title="Cancel booking" onClose={onClose}>
      <div className="form">
        <p className="sub">{booking.riderName} · {booking.rideType} · {fmtDateTime(booking.startsAt)}</p>
        {booking.seriesId && <ScopeChoice seriesId={booking.seriesId} value={scope} onChange={setScope} />}
        {note && <div className="note">{note}</div>}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions"><Btn onClick={onClose}>Keep booking</Btn><Btn kind="danger" disabled={busy} onClick={() => void go()}>Cancel booking</Btn></div>
      </div>
    </Modal>
  );
}

export function MyBookings() {
  const { currency, branchId } = useBranch(); // also sets club time for everything on screen
  const act = useAct();
  const { can } = useAuth();
  const [booking, setBooking] = useState<Mine | null>(null);
  const [plan, setPlan] = useState<{ rider: Mine; pkg: Pack } | null>(null);
  const q = useQuery<{ bookings: Booking[]; waitlist: Wait[] }>('/bookings/mine');
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine').data?.riders ?? [];
  const rideTypes = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null).data?.rideTypes ?? [];
  const [openedAt] = useState(() => Date.now());
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming');
  const [who, setWho] = useState('all');
  const [drop, setDrop] = useState<Booking | null>(null);
  const [move, setMove] = useState<Booking | null>(null);
  const upcoming = (b: Booking) => Date.parse(b.endsAt) > openedAt && (b.status === BOOKING_STATUS.CONFIRMED || b.status === BOOKING_STATUS.CHECKED_IN || (b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT && (!b.holdExpiresAt || Date.parse(b.holdExpiresAt) > openedAt)));
  const changeable = (b: Booking) => b.status !== BOOKING_STATUS.CHECKED_IN && Date.parse(b.startsAt) > openedAt;

  /** What is paid and what is still owed, date by date. */
  const paid = (b: Booking) => {
    if (b.inReview) return <span className="sub">Nothing to pay until approved</span>;
    if (b.payWith === PAY_WITH.PACKAGE) return 'Package';
    if (b.receiptNumber) return <span>Paid<br /><span className="sub">Receipt {b.receiptNumber}</span></span>;
    if (!b.priceMinor) return 'Free';
    const by = b.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? '' : b.payAtSession ? 'at the session' : b.holdExpiresAt ? `by ${fmtTime(b.holdExpiresAt)}` : '';
    return <span>Due {money(b.priceMinor, currency)}<br /><span className="sub">{by}</span></span>;
  };
  const owed = (list: Booking[]) => list.filter((b) => b.payWith === PAY_WITH.OFFICE && !b.receiptNumber && !b.inReview).reduce((n, b) => n + b.priceMinor, 0);
  const status = (b: Booking) => <span><Badge value={b.inReview ? 'in_review' : b.status} />{b.inReview && b.holdExpiresAt && <><br /><span className="sub">Held until {fmtDateTime(b.holdExpiresAt)}</span></>}{b.weekly && <><br /><span className="sub">{tr('Weekly')}</span></>}</span>;

  return (
    <>
      <PageHead title="My bookings" actions={
        <>
          <Btn onClick={() => void act(() => addToCalendar())}>Add all to calendar</Btn>
          {can('POST /slots/bookings') && riders.map((r) => <Btn key={r.id} kind="primary" onClick={() => setBooking(r)}>{riders.length > 1 ? `${tr('Book a ride')}: ${r.fullName}` : 'Book a ride'}</Btn>)}
        </>
      } />
      <div className="page">
        <Load q={q}>{(d) => {
          const own = d.bookings.filter((b) => who === 'all' || b.riderId === who);
          const next = own.filter(upcoming).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
          // Everything that is not coming: ridden, missed, cancelled. Newest first, as the server sends it.
          const past = own.filter((b) => !upcoming(b));
          const columns = [
            { head: 'Booking ID', cell: (b: Booking) => <b>{b.number}</b>, width: '0.9fr' },
            ...(riders.length > 1 ? [{ head: 'Rider', cell: (b: Booking) => b.riderName }] : []),
            { head: 'Rider PackageID', cell: (b: Booking) => b.packageNumber ?? '—', width: '0.9fr' },
            { head: 'Date', cell: (b: Booking) => <span className="nowrap">{fmtDate(b.startsAt)}</span>, width: '1.1fr' },
            { head: 'Time', cell: (b: Booking) => <span className="nowrap">{fmtTime(b.startsAt)}</span>, width: '0.6fr' },
            { head: 'Ride Type', cell: (b: Booking) => <b>{b.rideType}</b> },
            { head: 'Arena', cell: (b: Booking) => b.arenaName ?? '—' },
          ];
          return (
            <>
              {riders.length > 1 && <Tabs tabs={[{ id: 'all', label: 'All' }, ...riders.map((r) => ({ id: r.id, label: r.fullName }))]} value={who} onChange={setWho} />}
              {next[0] && <div className="hero"><span className="hero-l">{tr('Next lesson')} · {fmtDay(next[0].startsAt)}</span><span className="hero-t">{fmtTime(next[0].startsAt)}</span><span className="hero-s">{next[0].rideType} · {next[0].riderName}</span></div>}
              {/* read again whenever a booking changes, so the number left is never stale */}
              <div className="packs" key={d.bookings.map((b) => b.id + b.status).join()}>
                {riders.filter((r) => who === 'all' || r.id === who).map((r) => <RiderPackages key={r.id} rider={r} rideTypes={rideTypes} onPlan={can('POST /slots/bookings') ? (pkg) => setPlan({ rider: r, pkg }) : undefined} />)}
              </div>
              <Card title="Bookings" actions={<Tabs tabs={[{ id: 'upcoming', label: 'Upcoming' }, { id: 'past', label: 'Past' }]} value={when} onChange={setWhen} />}>
                {when === 'upcoming' ? (
                  <>
                    {owed(next) > 0 && <p className="sub">Still to pay at the office: <b>{money(owed(next), currency)}</b>. You can pay everything at once or each date as it comes.</p>}
                    <Table rowKey={(b) => b.id} rows={next} empty="No upcoming bookings." cols={[
                      ...columns,
                      { head: 'Status', cell: status },
                      { head: 'Payment', cell: paid },
                      { head: '', right: true, width: '2.2fr', cell: (b: Booking) => (
                        <span className="actions">
                          {changeable(b) && !b.inReview && <Btn small onClick={() => setMove(b)}>Reschedule</Btn>}
                          {changeable(b) && <Btn small kind="danger" onClick={() => setDrop(b)}>Cancel</Btn>}
                          <More items={[{ label: 'Add to calendar', onClick: () => void act(() => addToCalendar(b.id)) }]} />
                        </span>
                      ) },
                    ]} />
                  </>
                ) : (
                  <Table rowKey={(b) => b.id} rows={past} empty="No past bookings." cols={[
                    ...columns,
                    { head: 'Attendance Status', cell: (b: Booking) => { const a = attendanceOf(b); return a ? label(a) : '—'; } },
                    { head: 'Status', cell: status },
                  ]} />
                )}
              </Card>
              {SHOW.waitlist && d.waitlist.length > 0 && (
                <Card title="Waitlist">
                  <Table rowKey={(w) => w.id} rows={d.waitlist} cols={[
                    { head: 'When', cell: (w) => fmtDateTime(w.startsAt) }, { head: 'Ride', cell: (w) => <b>{w.title}</b> }, { head: 'Rider', cell: (w) => w.riderName },
                    { head: 'Status', cell: (w) => <span><Badge value={w.status} />{w.offerExpiresAt && <><br /><span className="sub">Answer by {fmtDateTime(w.offerExpiresAt)}</span></>}</span> },
                    { head: '', right: true, width: '1.6fr', cell: (w) => (
                      <span className="actions">
                        <Btn small kind="danger" onClick={() => void act(() => post(`/waitlist/${w.id}/leave`), 'Removed from the waitlist').then(q.reload)}>Leave</Btn>
                      </span>
                    ) },
                  ]} />
                </Card>
              )}
            </>
          );
        }}</Load>
      </div>
      {plan && <PlanBooking rider={plan.rider} pkg={plan.pkg} onClose={() => setPlan(null)} onDone={() => { setPlan(null); q.reload(); }} />}
      {booking && <BookSlots rider={booking} onClose={() => setBooking(null)} onDone={() => { setBooking(null); q.reload(); }} />}
      {drop && <CancelDialog booking={drop} onClose={() => setDrop(null)} onDone={() => { setDrop(null); q.reload(); }} />}
      {move && <RescheduleDialog booking={{ ...move, title: move.rideType }} onClose={() => setMove(null)} onDone={() => { setMove(null); q.reload(); }} />}
    </>
  );
}
