import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { BOOKING_STATUS, MANAGER_ROLES, OCCURRENCE_STATUS } from '../constants';
import { tr } from '../i18n';
import { attendanceOf } from '../lib/attendance';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtTime, label, todayLocal } from '../lib/format';
import type { Occurrence, RosterBooking } from '../lib/types';
import { qs, useQuery } from '../lib/useApi';
import { DateField } from '../ui/DateField';
import { Badge, Btn, Card, Empty, Load, PageHead, Table, useAct } from '../ui/kit';

/** Kept in step with the API: a coach has the day of the ride and the day after; check-in opens an hour before. */
const COACH_DAYS = 1;
const OPENS_BEFORE_MS = 60 * 60_000;
const MARKS = [{ value: 'present', text: 'Present', done: 'Marked present' }, { value: 'late', text: 'Late', done: 'Marked late' }, { value: 'absent', text: 'Absent', done: 'Marked absent' }] as const;

/** Who came: the rides of a day, each rider marked present, late or absent. A coach sees only their own rides. */
export function Attendance() {
  const { user } = useAuth();
  const { branchId, branch } = useBranch();
  const [day, setDay] = useState(todayLocal());
  const rides = useQuery<Occurrence[]>(branchId && day ? `/schedule${qs({ branchId, from: dayStartIso(day), to: dayEndIso(day), kind: 'ride' })}` : null);
  const manager = (MANAGER_ROLES as readonly string[]).includes(user!.role);
  const closed = !manager && day < addDays(todayLocal(), -COACH_DAYS);

  return (
    <>
      <PageHead title="Attendance" sub={branch?.name} />
      <div className="page">
        <div className="field attendance-day">
          <label htmlFor="attendance-day">{tr('Date')}</label>
          <DateField id="attendance-day" value={day} max={todayLocal()} required onChange={(e) => setDay(e.target.value)} />
        </div>
        {closed && <div className="note" role="status">{tr('Attendance for this day is closed. Ask a manager to change it.')}</div>}
        <Load q={rides}>{(list) => {
          const shown = list.filter((o) => o.status !== OCCURRENCE_STATUS.CANCELLED && o.status !== OCCURRENCE_STATUS.DRAFT).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
          if (!shown.length) return <Empty>No rides on this day.</Empty>;
          return <>{shown.map((o) => <RideAttendance key={o.id} ride={o} closed={closed} />)}</>;
        }}</Load>
      </div>
    </>
  );
}

function RideAttendance({ ride, closed }: { ride: Occurrence; closed: boolean }) {
  const act = useAct();
  const roster = useQuery<{ bookings: RosterBooking[] }>(`/bookings${qs({ occurrenceId: ride.id })}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const open = now >= Date.parse(ride.startsAt) - OPENS_BEFORE_MS;
  const started = now >= Date.parse(ride.startsAt);

  const mark = async (b: RosterBooking, m: (typeof MARKS)[number]) => {
    setBusy(b.id);
    if (await act(() => post(`/bookings/${b.id}/mark`, { attendance: m.value }), tr(m.done))) roster.reload();
    setBusy(null);
  };
  const choices = (b: RosterBooking) => {
    if (b.inReview) return <span className="sub">{tr('Waiting for approval')}</span>;
    const now = attendanceOf(b);
    const unpaid = b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT;
    return (
      <span className="actions marks" role="group" aria-label={`${tr('Attendance')}: ${b.riderName}`}>
        {MARKS.map((m) => (
          <Btn key={m.value} small kind={now === m.value ? 'primary' : undefined}
            disabled={closed || busy === b.id || (m.value === 'absent' ? !started : !open || unpaid)}
            onClick={() => { if (now !== m.value) void mark(b, m); }}>{m.text}</Btn>
        ))}
        {unpaid && <span className="sub">{tr('Payment not recorded')}</span>}
      </span>
    );
  };

  return (
    <Card title={`${fmtTime(ride.startsAt)}–${fmtTime(ride.endsAt)} · ${ride.title}`}>
      <div className="sub">{[ride.arenaName, ride.coachName].filter(Boolean).join(' · ')}{!open && ` · ${tr('Attendance opens an hour before the ride.')}`}</div>
      <Load q={roster}>{(d) => (
        <Table rowKey={(b) => b.id} rows={d.bookings} empty="No riders booked." cols={[
          { head: 'Rider', cell: (b) => <b>{b.riderName}</b>, width: '1.4fr' },
          { head: 'Level', cell: (b) => label((b as RosterBooking & { level?: string }).level ?? ''), width: '0.8fr' },
          { head: 'Attendance Status', cell: (b) => { const a = attendanceOf(b); return a ? <Badge value={a} /> : '—'; }, width: '0.8fr' },
          { head: '', right: true, cell: choices, width: '1.8fr' },
        ]} />
      )}</Load>
    </Card>
  );
}
