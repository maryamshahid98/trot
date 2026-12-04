import { useState } from 'react';
import { useBranch } from '../lib/branch';
import { bookedWith, fmtDay, fmtTime } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { Badge, Btn, Load, Table } from '../ui/kit';
import { BookingDetail } from './Bookings';
import type { Row } from './Bookings';

/** A rider's coming bookings inside the booking window. Opening one gives everything the Bookings screen can do with it. */
export function RiderBookings({ riderId, onChanged }: { riderId: string; onChanged: () => void }) {
  const { branchId } = useBranch();
  const [from] = useState(() => new Date().toISOString());
  const q = useQuery<{ bookings: Row[] }>(branchId ? `/bookings/register${qs({ branchId, riderId, from, limit: 50 })}` : null);
  const [open, setOpen] = useState<Row | null>(null);
  const changed = () => { q.reload(); onChanged(); };
  const shown = open && (q.data?.bookings.find((b) => b.id === open.id) ?? open);
  return (
    <>
      <Load q={q}>{(d) => (
        <Table rowKey={(b) => b.id} rows={d.bookings} empty="No coming bookings." onRow={setOpen} cols={[
          { head: 'When', width: '1.3fr', cell: (b) => <b>{`${fmtDay(b.startsAt)}, ${fmtTime(b.startsAt)}`}</b> },
          { head: 'Ride', width: '1.2fr', cell: (b) => b.rideType },
          { head: 'Arena', cell: (b) => b.arenaName ?? '—' },
          { head: 'Package / Ride ID', cell: bookedWith },
          { head: 'Status', cell: (b) => <Badge value={b.status} /> },
          { head: '', right: true, width: '0.8fr', cell: (b) => <Btn small onClick={() => setOpen(b)}>Manage</Btn> },
        ]} />
      )}</Load>
      {shown && <BookingDetail booking={shown} onClose={() => setOpen(null)} onChanged={changed} />}
    </>
  );
}
