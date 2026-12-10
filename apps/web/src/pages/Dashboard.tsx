import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ROLE } from '../constants';
import { useBranch } from '../lib/branch';
import { dayEndIso, dayStartIso, fmtDay, fmtTime, label, money, pct, todayLocal } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { Badge, Card, Load, PageHead, Row, Stat, Table } from '../ui/kit';
import { ClassDialog } from './ClassDialog';
import { DashboardCalendar, daysShown } from './DashboardCalendar';
import type { Shown } from './DashboardCalendar';

interface Revenue { receipts: number; grossMinor: number; netMinor: number }
interface Util { classes: number; places: number; filled: number; utilisation: number | null }
interface Unpaid { unpaid: unknown[]; owedMinor: number }

const CALENDAR_ROLES: readonly string[] = [ROLE.OWNER, ROLE.MANAGER, ROLE.COACH];

export function Dashboard() {
  const { can, user } = useAuth();
  // The owner, managers and coaches get the arena calendar; other staff keep the list of today's rides.
  const calendar = CALENDAR_ROLES.includes(user?.title ?? user?.role ?? '');
  const { branchId, branch, currency } = useBranch();
  const [open, setOpen] = useState<Occurrence | null>(null);
  const [showing, setShowing] = useState<Shown>(() => ({ view: 'day', day: todayLocal() }));
  // The figures cover the day or week on the calendar; without one, today.
  const days = calendar ? daysShown(showing) : [todayLocal()];
  const first = days[0]!;
  const last = days[days.length - 1]!;
  const range = { branchId, from: dayStartIso(first), to: dayEndIso(last) };
  const isToday = days.length === 1 && first === todayLocal();
  const when = isToday ? 'today' : days.length === 1 ? fmtDay(dayStartIso(first)) : `${fmtDay(dayStartIso(first))} – ${fmtDay(dayStartIso(last))}`;
  const figures = can('GET /reports/revenue');
  const today = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ ...range, kind: 'ride' })}` : null);
  const rev = useQuery<Revenue>(branchId && figures ? `/reports/revenue${qs(range)}` : null);
  // With a calendar, every open time counts, booked or not; the other view counts only the rides that are running.
  const offered = useQuery<{ places: number; filled: number }>(branchId && figures && calendar ? `/calendar/filled${qs({ branchId, from: first, to: last })}` : null);
  const util = useQuery<Util>(branchId && figures && !calendar ? `/reports/utilisation${qs(range)}` : null);
  const places = calendar ? offered.data && { ...offered.data, utilisation: offered.data.places ? offered.data.filled / offered.data.places : null } : util.data;
  // The list of other staff has always shown everything still owed, not just today's.
  const unpaid = useQuery<Unpaid>(branchId && figures ? `/reports/unpaid${qs(calendar ? range : { branchId })}` : null);
  const live = (today.data ?? []).filter((o) => o.status !== 'cancelled');
  const reload = () => { today.reload(); rev.reload(); util.reload(); offered.reload(); unpaid.reload(); };

  return (
    <>
      <PageHead title="Dashboard" sub={`${branch?.name ?? ''} · ${when}`} />
      <div className="page">
        {figures && (
          <Row>
            <Stat label={isToday ? 'Taken today' : 'Taken'} value={rev.data ? money(rev.data.netMinor, currency) : '—'} sub={rev.data ? `${rev.data.receipts} ${rev.data.receipts === 1 ? 'receipt' : 'receipts'}` : undefined} tone="indigo" />
            <Stat label="Places filled" tone="coral" value={places ? pct(places.utilisation) : '—'} sub={places ? `${places.filled} of ${places.places} places` : undefined} />
            <Stat label="Rides" value={String(live.length)} sub="not cancelled" />
            <Stat label="Owed by riders" value={unpaid.data ? money(unpaid.data.owedMinor, currency) : '—'} sub={unpaid.data ? `${unpaid.data.unpaid.length} let in without paying` : undefined} />
          </Row>
        )}
        {calendar ? <DashboardCalendar showing={showing} onShow={setShowing} onChanged={reload} /> : <Card title="Today" flex>
          <Load q={today}>{(list) => (
            <Table rowKey={(o) => o.id} rows={[...list].sort((a, b) => a.startsAt.localeCompare(b.startsAt))} empty="Nothing is scheduled today." onRow={setOpen} cols={[
              { head: 'Time', cell: (o) => `${fmtTime(o.startsAt)}–${fmtTime(o.endsAt)}`, width: '0.9fr' },
              { head: 'Ride', cell: (o) => <b>{o.title}</b>, width: '1.6fr' },
              { head: 'Type', cell: (o) => label(o.format), width: '0.9fr' },
              { head: 'Where', cell: (o) => o.arenaName }, { head: 'Coach', cell: (o) => o.coachName },
              { head: 'Places left', cell: (o) => `${Math.max(0, (o.places ?? o.capacity) - o.booked)} of ${o.places ?? o.capacity}`, width: '0.6fr' }, { head: 'Status', cell: (o) => <Badge value={o.status} />, width: '0.9fr' },
            ]} />
          )}</Load>
        </Card>}
      </div>
      {open && <ClassDialog occ={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}
