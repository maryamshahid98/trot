import { DateField } from '../ui/DateField';
import { useState } from 'react';
import { addDays, dayEndIso, dayStartIso, fmtDate, fmtTime, label, money, todayLocal } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { Badge, Btn, Card, Load, PageHead, Table } from '../ui/kit';
import { ClassDialog } from './ClassDialog';
import { NewBooking, useOpenSessions } from './NewBooking';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { PATH } from '../constants';
import { Reviews } from './Reviews';
import { tr } from '../i18n';

/** The day sheet: pick a day, open a class or ride, and handle its riders, payments and check-in. */
export function Bookings() {
  const { branchId, branch } = useBranch();
  const [day, setDay] = useState(todayLocal());
  const [open, setOpen] = useState<Occurrence | null>(null);
  const [adding, setAdding] = useState(false);
  const { can } = useAuth();
  const sessions = useOpenSessions(branchId);
  const canBook = can('POST /bookings') && sessions.list.length > 0;
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(day), to: dayEndIso(day) })}` : null);
  return (
    <>
      <PageHead title="Bookings" sub={`${branch?.name ?? ''} · ${fmtDate(dayStartIso(day))}`} actions={
        <>
          <Btn onClick={() => setDay(addDays(day, -1))}>‹ Day</Btn>
          <DateField className="chip" type="date" aria-label="Day" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
          <Btn onClick={() => setDay(todayLocal())}>Today</Btn>
          <Btn onClick={() => setDay(addDays(day, 1))}>Day ›</Btn>
          {canBook && <Btn kind="primary" onClick={() => setAdding(true)}>New booking</Btn>}
        </>
      } />
      <div className="page">
        <Reviews branchId={branchId} onChanged={q.reload} />
        {can('POST /schedule') && sessions.ready && !sessions.list.length && (
          <div className="note">{tr('There is nothing to book yet. First use “Create classes and rides” on the Calendar.')} <Link to={PATH.CALENDAR}>{tr('Open the Calendar')}</Link></div>
        )}
        <Card title="Classes and rides on this day" flex>
          <p className="sub" style={{ marginTop: -8 }}>Click one to see its riders.</p>
          <Load q={q}>{(list) => (
            <Table rowKey={(o) => o.id} rows={[...list].sort((a, b) => a.startsAt.localeCompare(b.startsAt))} empty="Nothing is scheduled this day." onRow={setOpen} cols={[
              { head: 'Time', cell: (o) => `${fmtTime(o.startsAt)}–${fmtTime(o.endsAt)}`, width: '0.9fr' }, { head: 'Class or ride', cell: (o) => <b>{o.title}</b>, width: '1.6fr' },
              { head: 'Where', cell: (o) => o.arenaName }, { head: 'Coach', cell: (o) => o.coachName }, { head: 'Horses', cell: (o) => o.horses || <span className="sub">{o.status === 'cancelled' ? '—' : tr('Not assigned')}</span> }, { head: 'Price', cell: (o) => money(o.priceMinor), width: '0.8fr' },
              { head: 'Places left', cell: (o) => `${Math.max(0, (o.places ?? o.capacity) - o.booked)} of ${o.places ?? o.capacity}`, width: '0.6fr' }, { head: 'Level', cell: (o) => label(o.minLevel), width: '0.8fr' }, { head: 'Status', cell: (o) => <Badge value={o.status} />, width: '0.9fr' },
            ]} />
          )}</Load>
        </Card>
      </div>
      {adding && <NewBooking sessions={sessions.list} onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); sessions.reload(); }} />}
      {open && <ClassDialog occ={open} onClose={() => setOpen(null)} onChanged={q.reload} />}
    </>
  );
}
