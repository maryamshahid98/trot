import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { tr } from '../i18n';
import { fmtDateTime } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { Badge, Btn, Card, Table, useAct } from '../ui/kit';
import { FormDialog } from '../ui/FormDialog';
import { RiderDialog } from './people/RiderDialog';

interface Review { id: string; number: string; riderId: string; riderName: string; riderStatus: string; title: string; startsAt: string; decideBy: string }

/** Places held while a rider's papers are checked. Open the rider, check the documents and activate them, then approve. */
export function Reviews({ branchId, onChanged }: { branchId: string | null; onChanged: () => void }) {
  const act = useAct();
  const { can } = useAuth();
  const q = useQuery<{ reviews: Review[] }>(branchId && can('GET /bookings/reviews') ? `/bookings/reviews${qs({ branchId })}` : null);
  const [rider, setRider] = useState<string | null>(null);
  const [reject, setReject] = useState<Review | null>(null);
  const list = q.data?.reviews ?? [];
  const refresh = () => { q.reload(); onChanged(); };
  if (!list.length) return null;
  return (
    <Card title="Pending approvals">
      <p className="sub">{tr('Open the rider, check the documents and set the rider to active. Then approve. A place is released if nobody decides in time.')}</p>
      <Table rowKey={(r) => r.id} rows={list} cols={[
        { head: 'Rider', cell: (r) => <span><b>{r.riderName}</b><br /><Badge value={r.riderStatus} /></span> },
        { head: 'Ride', cell: (r) => <span>{r.title}<br /><span className="sub">{fmtDateTime(r.startsAt)}</span></span>, width: '1.5fr' },
        { head: 'Decide by', cell: (r) => fmtDateTime(r.decideBy) },
        { head: '', right: true, width: '2fr', cell: (r) => (
          <span className="actions">
            <Btn small onClick={() => setRider(r.riderId)}>Open rider</Btn>
            {can('POST /bookings/:/review') && <Btn small kind="primary" onClick={() => void act(() => post(`/bookings/${r.id}/review`, { decision: 'approve' }), 'Booking approved').then(refresh)}>Approve</Btn>}
            {can('POST /bookings/:/review') && <Btn small kind="danger" onClick={() => setReject(r)}>Reject</Btn>}
          </span>
        ) },
      ]} />
      {rider && <RiderDialog riderId={rider} onClose={() => { setRider(null); refresh(); }} onChanged={refresh} />}
      {reject && <FormDialog done="Booking rejected" title={`Reject: ${reject.riderName}`} submit="Reject and release the place" onClose={() => setReject(null)} onDone={() => { setReject(null); refresh(); }}
        fields={[{ name: 'reason', label: 'Reason (sent to the family)', type: 'text', required: true }]} onSubmit={(v) => post(`/bookings/${reject.id}/review`, { decision: 'reject', reason: v.reason })} />}
    </Card>
  );
}
