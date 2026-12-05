import { tr } from '../../i18n';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useBranch } from '../../lib/branch';
import { label } from '../../lib/format';
import { qs, useQuery } from '../../lib/useApi';
import type { Family, Rider } from '../../lib/types';
import { FamilyTable } from './FamilyTable';
import { useAuth } from '../../auth/AuthContext';
import { SHOW } from '../../constants';
import { Badge, Btn, Card, Load, Pager, PageHead, Table, Avatar, Tabs } from '../../ui/kit';
import { EditParent } from './EditRider';
import type { ParentAccount } from './EditRider';
import { NewRider } from './NewRider';
import { RiderDialog } from './RiderDialog';

const PAGE = 25;
export function People() {
  const { can } = useAuth();
  const { branchId, branch } = useBranch();
  const [params] = useSearchParams();
  const urlQ = params.get('q') ?? '';
  const [q, setQ] = useState(urlQ);
  const [seenUrlQ, setSeenUrlQ] = useState(urlQ);
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  // The top search box can send a new search while this screen is already open.
  if (seenUrlQ !== urlQ) { setSeenUrlQ(urlQ); setQ(urlQ); setOffset(0); }
  const [open, setOpen] = useState<string | null>(null);
  const [parent, setParent] = useState<{ riderId: string; account: ParentAccount } | null>(null);
  const [view, setView] = useState('all');
  // The desk sees families; a coach sees only the riders of their own classes.
  const grouped = can('GET /riders/directory');
  const show = (id: string) => setOpen(id);
  const [adding, setAdding] = useState(false);
  const filter = { branchId, q: q.trim(), status, limit: PAGE, offset };
  const list = useQuery<{ total: number; totalFamilies?: number; riders?: Rider[]; families?: Family[] }>(branchId ? (grouped ? `/riders/directory${qs({ ...filter, view })}` : `/riders${qs(filter)}`) : null);
  return (
    <>
      <PageHead title="Riders" sub={`${branch?.name ?? ''} · ${list.data?.total ?? 0} ${tr('riders')}`} actions={<>
        <Tabs tabs={[{ id: '', label: 'All' }, { id: 'active', label: 'Active' }, ...(SHOW.riderLimits ? [{ id: 'pending_review', label: 'Pending review' }, { id: 'restricted', label: 'Restricted' }] : []), { id: 'inactive', label: 'Inactive' }]} value={status} onChange={(s) => { setStatus(s); setOffset(0); }} />
        {can('POST /riders') ? <Btn kind="primary" onClick={() => setAdding(true)}>New rider</Btn> : null}
      </>} />
      <div className="page">
        <Card flex>
          <div className="filters">
            <input aria-label="Search riders" placeholder={grouped ? 'Search name, mobile or email' : 'Search by name'} value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
            {grouped && <Tabs tabs={[{ id: 'all', label: 'All' }, { id: 'adults', label: 'Adults' }, { id: 'parents', label: 'Parents' }, { id: 'children', label: 'Children' }]} value={view} onChange={(v) => { setView(v); setOffset(0); }} />}
          </div>
          <Load q={list}>{(d) => (
            <>
              {d.families ? <FamilyTable families={d.families} flat={view === 'adults'} onOpen={show} onParent={(riderId, key) => {
                const p = d.families!.find((x) => x.key === key)?.parent;
                if (p && can('PATCH /riders/:/account')) setParent({ riderId, account: { accountId: key, fullName: p.name, phone: p.phone, email: p.email, loginAllowed: p.loginAllowed } });
                else show(riderId);
              }} /> : (
                <Table rowKey={(r) => r.id} rows={d.riders ?? []} empty="No riders found." onRow={(r) => show(r.id)} cols={[
                  { head: 'Rider', cell: (r) => <span className="who"><Avatar name={r.fullName} /><b>{r.fullName}</b></span>, width: '1.6fr' }, { head: 'DOB', cell: (r) => r.dateOfBirth },
                  { head: 'Skill Level', cell: (r) => label(r.level) }, { head: 'Status', cell: (r) => <Badge value={r.status} /> }, { head: 'Walk-in', cell: (r) => (r.isWalkIn ? 'Yes' : ''), width: '0.6fr' },
                ]} />
              )}
              <Pager offset={offset} page={PAGE} total={d.totalFamilies ?? d.total} onChange={setOffset} />
            </>
          )}</Load>
        </Card>
      </div>
      {parent && <EditParent riderId={parent.riderId} parent={parent.account} onClose={() => setParent(null)} onDone={() => { setParent(null); list.reload(); }} />}
      {open && <RiderDialog riderId={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
      {adding && <NewRider onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); list.reload(); show(id); }} />}
    </>
  );
}
