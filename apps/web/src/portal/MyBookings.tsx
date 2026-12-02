import { useState } from 'react';
import { fetchFile, post } from '../api/client';
import { BOOKING_STATUS, PAY_WITH } from '../constants';
import { useBranch } from '../lib/branch';
import { fmtDate, fmtDateTime, fmtDay, fmtTime, money } from '../lib/format';
import { errorText, useQuery } from '../lib/useApi';
import { RescheduleDialog, ScopeChoice } from '../pages/Reschedule';
import { Badge, Btn, Card, Load, Modal, More, PageHead, Table, useAct, useToast } from '../ui/kit';
import { tr } from '../i18n';

interface Booking { id: string; status: string; payWith: string; holdExpiresAt: string | null; riderName: string; title: string; startsAt: string; endsAt: string; seriesId: string | null; payAtSession: boolean; inReview: boolean; reviewNote: string | null; priceMinor: number; receiptNumber: string | null }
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
interface Pack { id: string; riderId: string; family: boolean; name: string; balance: number; status: string; validUntil: string }

function RiderPackages({ rider }: { rider: Mine }) {
  const q = useQuery<{ packages: Pack[] }>(`/riders/${rider.id}/packages`);
  return <>{(q.data?.packages ?? []).filter((p) => p.status === 'active' && (!p.family || p.riderId === rider.id)).map((p) => (
    <div className="tile" key={p.id}><span className="tile-n">{p.balance}</span><span><b>{p.family ? tr('Family') : rider.fullName}</b><br /><span className="sub">{p.name}{p.family ? ` (${rider.fullName})` : ''} · {tr('valid until')} {fmtDate(p.validUntil)}</span></span></div>
  ))}</>;
}

/** What is left in each rider's packages. */
function ClassesLeft() {
  const q = useQuery<{ riders: Mine[] }>('/riders/mine');
  if (!q.data?.riders.length) return null;
  return <div className="tiles">{q.data.riders.map((r) => <RiderPackages key={r.id} rider={r} />)}</div>;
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
  return (
    <Modal title="Cancel booking" onClose={onClose}>
      <div className="form">
        <p className="sub">{booking.riderName} · {booking.title} · {fmtDateTime(booking.startsAt)}</p>
        {booking.seriesId && <ScopeChoice value={scope} onChange={setScope} />}
        <div className="note">A late cancellation may still be charged under the club's rules. For money already paid, ask at the office.</div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions"><Btn onClick={onClose}>Keep booking</Btn><Btn kind="danger" disabled={busy} onClick={() => void go()}>Cancel booking</Btn></div>
      </div>
    </Modal>
  );
}

export function MyBookings() {
  const { currency } = useBranch(); // also sets club time for everything on screen
  const act = useAct();
  const q = useQuery<{ bookings: Booking[]; waitlist: Wait[] }>('/bookings/mine');
  const [openedAt] = useState(() => Date.now());
  const [drop, setDrop] = useState<Booking | null>(null);
  const [move, setMove] = useState<Booking | null>(null);
  const upcoming = (b: Booking) => Date.parse(b.endsAt) > openedAt && (b.status === BOOKING_STATUS.CONFIRMED || b.status === BOOKING_STATUS.CHECKED_IN || (b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT && (!b.holdExpiresAt || Date.parse(b.holdExpiresAt) > openedAt)));

  /** What is paid and what is still owed, date by date. */
  const paid = (b: Booking) => {
    if (b.inReview) return <span className="sub">Nothing to pay until approved</span>;
    if (b.payWith === PAY_WITH.PACKAGE) return 'Package';
    if (b.receiptNumber) return <span>Paid<br /><span className="sub">Receipt {b.receiptNumber}</span></span>;
    if (!b.priceMinor) return 'Free';
    const when = b.status !== BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? '' : b.payAtSession ? 'at the session' : b.holdExpiresAt ? `by ${fmtTime(b.holdExpiresAt)}` : '';
    return <span>Due {money(b.priceMinor, currency)}<br /><span className="sub">{when}</span></span>;
  };
  const owed = (list: Booking[]) => list.filter((b) => b.payWith === PAY_WITH.OFFICE && !b.receiptNumber && !b.inReview).reduce((n, b) => n + b.priceMinor, 0);

  return (
    <>
      <PageHead title="My bookings" actions={<Btn onClick={() => void act(() => addToCalendar())}>Add all to calendar</Btn>} />
      <div className="page">
        {/* read again whenever a booking changes, so the number left is never stale */}
        <Load q={q}>{(d) => (
          <>
            {(() => { const next = d.bookings.filter(upcoming).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))[0]; return next ? (<div className="hero"><span className="hero-l">{tr('Next lesson')} · {fmtDay(next.startsAt)}</span><span className="hero-t">{fmtTime(next.startsAt)}</span><span className="hero-s">{next.title} · {next.riderName}</span></div>) : null; })()}
            <ClassesLeft key={d.bookings.map((b) => b.id + b.status).join()} />
            <Card title="Coming up">
              {owed(d.bookings.filter(upcoming)) > 0 && <p className="sub">Still to pay at the office: <b>{money(owed(d.bookings.filter(upcoming)), currency)}</b>. You can pay everything at once or each date as it comes.</p>}
              <Table rowKey={(b) => b.id} rows={d.bookings.filter(upcoming).reverse()} empty="No upcoming bookings." cols={[
                { head: 'When', cell: (b) => fmtDateTime(b.startsAt), width: '1.4fr' }, { head: 'Class or ride', cell: (b) => <b>{b.title}</b> }, { head: 'Rider', cell: (b) => b.riderName },
                { head: 'Status', cell: (b) => <span><Badge value={b.inReview ? 'in_review' : b.status} />{b.inReview && b.holdExpiresAt && <><br /><span className="sub">Held until {fmtDateTime(b.holdExpiresAt)}</span></>}{b.seriesId && <><br /><span className="sub">Weekly</span></>}</span> },
                { head: 'Payment', cell: paid },
                { head: '', right: true, width: '1.8fr', cell: (b) => (
                  <span className="actions">
                    {b.status !== BOOKING_STATUS.CHECKED_IN && Date.parse(b.startsAt) > openedAt && !b.inReview && <Btn small onClick={() => setMove(b)}>Reschedule</Btn>}
                    <More items={[{ label: 'Add to calendar', onClick: () => void act(() => addToCalendar(b.id)) }, b.status !== BOOKING_STATUS.CHECKED_IN && Date.parse(b.startsAt) > openedAt && { label: 'Cancel', danger: true, onClick: () => setDrop(b) }]} />
                  </span>
                ) },
              ]} />
            </Card>
            {d.waitlist.length > 0 && (
              <Card title="Waitlist">
                <Table rowKey={(w) => w.id} rows={d.waitlist} cols={[
                  { head: 'When', cell: (w) => fmtDateTime(w.startsAt) }, { head: 'Class or ride', cell: (w) => <b>{w.title}</b> }, { head: 'Rider', cell: (w) => w.riderName },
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
        )}</Load>
      </div>
      {drop && <CancelDialog booking={drop} onClose={() => setDrop(null)} onDone={() => { setDrop(null); q.reload(); }} />}
      {move && <RescheduleDialog booking={move} onClose={() => setMove(null)} onDone={() => { setMove(null); q.reload(); }} />}
    </>
  );
}
