import { useState } from 'react';
import { BOOKING_STATUS } from '../constants';
import { tr } from '../i18n';
import { attendanceOf } from '../lib/attendance';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtTime, label, todayLocal } from '../lib/format';
import type { Occurrence } from '../lib/types';
import { qs, useQuery } from '../lib/useApi';
import { DateField } from '../ui/DateField';
import { Badge, Btn, Card, Load, Modal, Pager, PageHead, Table, Tabs } from '../ui/kit';
import { useAuth } from '../auth/AuthContext';
import { CancelRides } from './CancelRides';
import { ClassDialog } from './ClassDialog';
import { Reviews } from './Reviews';
import { RiderDialog } from './people/RiderDialog';

interface Row {
  id: string; number: string; status: string; attendance: string | null; payWith: string; inReview: boolean; riderId: string; riderName: string; mobile: string | null;
  parentName: string | null; weekly: boolean; packageNumber: string | null; occurrenceId: string; startsAt: string; endsAt: string; rideType: string; arenaName: string | null;
}
type Period = 'upcoming' | 'today' | 'past' | 'all' | 'day';
const PAGE = 25;

const state = (b: Row) => (
  <span><Badge value={b.inReview && b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? 'in_review' : b.status} />{b.weekly && <><br /><span className="sub">{tr('Weekly')}</span></>}</span>
);
const came = (b: Row) => { const a = attendanceOf(b); return a ? label(a) : '—'; };

/** One booking: what the club records about it, and everything that can be done with it. */
function BookingDetail({ booking, onClose, onChanged }: { booking: Row; onClose: () => void; onChanged: () => void }) {
  const { branchId } = useBranch();
  const [rider, setRider] = useState(false);
  const from = new Date(booking.startsAt).toISOString();
  const rides = useQuery<Occurrence[]>(`/schedule${qs({ branchId, from, to: new Date(booking.endsAt).toISOString() })}`);
  const occ = rides.data?.find((o) => o.id === booking.occurrenceId);
  const facts: [string, string | null][] = [
    ['Booking ID', booking.number], ['Rider PackageID', booking.packageNumber ?? label(booking.payWith)], ['Date', fmtDate(booking.startsAt)],
    ['Time', `${fmtTime(booking.startsAt)}–${fmtTime(booking.endsAt)}`], ['Ride Type', booking.rideType], ['Arena', booking.arenaName],
    ['Attendance Status', came(booking)], ['Parent', booking.parentName], ['Mobile Number', booking.mobile],
  ];
  return (
    <Modal title={`${booking.riderName} · ${booking.number}`} onClose={onClose} wide>
      <div className="actions" style={{ paddingBottom: 12 }}>{state(booking)}<span style={{ flex: 1 }} /><Btn small onClick={() => setRider(true)}>Open rider</Btn></div>
      <dl className="facts">
        {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{tr(k)}</dt><dd>{v}</dd></div>)}
      </dl>
      {booking.status === BOOKING_STATUS.CANCELLED
        ? <p className="note">{tr('This booking was cancelled.')}</p>
        : <Load q={rides}>{() => (occ ? <ClassDialog key={occ.id} inSlot only={booking.id} occ={occ} onClose={() => undefined} onChanged={() => { rides.reload(); onChanged(); }} /> : null)}</Load>}
      {rider && <RiderDialog riderId={booking.riderId} onClose={() => setRider(false)} onChanged={onChanged} />}
    </Modal>
  );
}

/** Every booking, one row each. New bookings are made from the rider. */
export function Bookings() {
  const { branchId, branch } = useBranch();
  const [period, setPeriod] = useState<Period>('upcoming');
  const [day, setDay] = useState(todayLocal());
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [openedAt] = useState(() => new Date().toISOString());
  const [open, setOpen] = useState<Row | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { can } = useAuth();
  const today = todayLocal();
  const range = {
    upcoming: { from: openedAt, to: undefined, order: 'asc' },
    today: { from: dayStartIso(today), to: dayStartIso(addDays(today, 1)), order: 'asc' },
    day: { from: dayStartIso(day), to: dayEndIso(day), order: 'asc' },
    past: { from: undefined, to: openedAt, order: 'desc' },
    all: { from: undefined, to: undefined, order: 'desc' },
  }[period];
  const q = useQuery<{ total: number; bookings: Row[] }>(branchId ? `/bookings/register${qs({ branchId, ...range, q: text.trim(), limit: PAGE, offset })}` : null);
  const pick = (p: Period) => { setPeriod(p); setOffset(0); };
  // The row behind the open window is read again after each change, so its status stays true.
  const shown = open && (q.data?.bookings.find((b) => b.id === open.id) ?? open);
  return (
    <>
      <PageHead title="Bookings" sub={branch?.name ?? ''} actions={
        <>
          <Tabs tabs={[{ id: 'upcoming', label: 'Upcoming' }, { id: 'today', label: 'Today' }, { id: 'past', label: 'Past' }, { id: 'all', label: 'All' }]} value={period} onChange={pick} />
          <DateField className="chip" type="date" aria-label="Day" value={period === 'day' ? day : ''} onChange={(e) => { if (e.target.value) { setDay(e.target.value); pick('day'); } }} />
          {can('POST /day-cancel') && <Btn kind="danger" onClick={() => setCancelling(true)}>Cancel rides</Btn>}
        </>
      } />
      <div className="page">
        <Reviews branchId={branchId} onChanged={q.reload} />
        <Card flex>
          <div className="filters">
            <input aria-label="Search bookings" placeholder="Name, mobile or ID" value={text} onChange={(e) => { setText(e.target.value); setOffset(0); }} />
          </div>
          <Load q={q}>{(d) => (
            <>
              <Table rowKey={(b) => b.id} rows={d.bookings} empty="No bookings found." onRow={setOpen} cols={[
                { head: 'Booking ID', cell: (b) => <b>{b.number}</b>, width: '0.9fr' },
                { head: 'Rider', cell: (b) => <b>{b.riderName}</b>, width: '1.3fr' },
                { head: 'Rider PackageID', cell: (b) => b.packageNumber ?? <span className="sub">{label(b.payWith)}</span>, width: '0.9fr' },
                { head: 'Date', cell: (b) => <span className="nowrap">{fmtDate(b.startsAt)}</span>, width: '1.1fr' },
                { head: 'Time', cell: (b) => <span className="nowrap">{fmtTime(b.startsAt)}</span>, width: '0.6fr' },
                { head: 'Ride Type', cell: (b) => b.rideType, width: '1.1fr' },
                { head: 'Arena', cell: (b) => b.arenaName ?? '—' },
                { head: 'Attendance Status', cell: came, width: '0.9fr' },
                { head: 'Status', cell: state, width: '1.1fr' },
              ]} />
              <Pager offset={offset} page={PAGE} total={d.total} onChange={setOffset} />
            </>
          )}</Load>
        </Card>
      </div>
      {cancelling && branchId && <CancelRides branchId={branchId} date={period === 'day' ? day : today} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); q.reload(); }} />}
      {shown && <BookingDetail booking={shown} onClose={() => setOpen(null)} onChanged={q.reload} />}
    </>
  );
}
