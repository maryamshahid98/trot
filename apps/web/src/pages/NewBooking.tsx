import { useState } from 'react';
import { tr } from '../i18n';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, money, places, todayLocal } from '../lib/format';
import { useBranch } from '../lib/branch';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { Btn, Modal, Table } from '../ui/kit';
import { AddBooking } from './ClassDialog';

const AHEAD_DAYS = 28;

/** Rides in the next four weeks that a rider can still be added to. */
export function useOpenSessions(branchId: string | null) {
  const [openedAt] = useState(() => Date.now());
  const today = todayLocal();
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(today), to: dayEndIso(addDays(today, AHEAD_DAYS - 1)), kind: 'ride' })}` : null);
  const list = (q.data ?? [])
    .filter((o) => o.status === 'published' && Date.parse(o.startsAt) > openedAt)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return { list, ready: q.data !== null, reload: q.reload };
}

/** "New booking" at the desk: pick the ride, then the rider, then how they pay. */
export function NewBooking({ sessions, onClose, onDone }: { sessions: Occurrence[]; onClose: () => void; onDone: () => void }) {
  const { currency } = useBranch();
  const [picked, setPicked] = useState<Occurrence | null>(null);
  if (picked) return <AddBooking occ={picked} onClose={onClose} onDone={onDone} />;
  const free = (o: Occurrence) => Math.max(0, (o.places ?? o.capacity) - o.booked);
  return (
    <Modal title="New booking: choose a ride" onClose={onClose} wide>
      <Table rowKey={(o) => o.id} rows={sessions} cols={[
        { head: 'When', cell: (o) => `${fmtDay(o.startsAt)}, ${fmtTime(o.startsAt)}` },
        { head: 'Ride', cell: (o) => <b>{o.title}</b>, width: '1.4fr' },
        { head: 'Where', cell: (o) => o.arenaName },
        { head: 'Price', cell: (o) => money(o.priceMinor, currency) },
        { head: 'Places left', cell: (o) => (free(o) ? places(free(o)) : tr('Full')) },
        { head: '', right: true, cell: (o) => <Btn small kind="primary" onClick={() => setPicked(o)}>{free(o) ? 'Choose' : 'Waitlist'}</Btn> },
      ]} />
    </Modal>
  );
}
