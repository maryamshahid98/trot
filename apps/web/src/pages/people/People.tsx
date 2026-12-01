import type { Values } from '../../ui/FormDialog';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, post } from '../../api/client';
import { RIDER_FILTER_STATUSES } from '../../constants';
import { useBranch } from '../../lib/branch';
import { label } from '../../lib/format';
import { qs, useQuery } from '../../lib/useApi';
import type { Rider } from '../../lib/types';
import { useAuth } from '../../auth/AuthContext';
import { FormDialog } from '../../ui/FormDialog';
import { Badge, Btn, Card, Load, PageHead, Table } from '../../ui/kit';
import { RiderDialog } from './RiderDialog';

const PAGE = 25;
/** Under 18 the club records the parent; from 18 the rider themselves. Nothing is asked until the birth date is in. */
const yearsOld = (dob: string) => {
  const d = new Date(`${dob}T00:00:00Z`);
  const n = new Date();
  const had = n.getUTCMonth() > d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() >= d.getUTCDate());
  return n.getUTCFullYear() - d.getUTCFullYear() - (had ? 0 : 1);
};
const born = (v: Values) => /^\d{4}-\d{2}-\d{2}$/.test(String(v.dateOfBirth ?? ''));
const minor = (v: Values) => born(v) && yearsOld(String(v.dateOfBirth)) < 18;
const adult = (v: Values) => born(v) && !minor(v);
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
  const [adding, setAdding] = useState(false);
  // Set when the server says this name and birth date exist: saving again then means "this is a different person".
  const duplicate = useRef('');
  const list = useQuery<{ total: number; riders: Rider[] }>(branchId ? `/riders${qs({ branchId, q: q.trim(), status, limit: PAGE, offset })}` : null);
  return (
    <>
      <PageHead title="Riders" sub={`${branch?.name ?? ''} · riders`} actions={can('POST /riders') ? <Btn kind="primary" onClick={() => setAdding(true)}>New rider</Btn> : undefined} />
      <div className="page">
        <Card flex>
          <div className="filters">
            <input aria-label="Search riders" placeholder="Search by name" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
            <select aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
              <option value="">Any status</option>{RIDER_FILTER_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
            </select>
          </div>
          <Load q={list}>{(d) => (
            <>
              <Table rowKey={(r) => r.id} rows={d.riders} empty="No riders found." onRow={(r) => setOpen(r.id)} cols={[
                { head: 'Rider', cell: (r) => <b>{r.fullName}</b>, width: '1.6fr' }, { head: 'Born', cell: (r) => r.dateOfBirth },
                { head: 'Level', cell: (r) => label(r.level) }, { head: 'Status', cell: (r) => <Badge value={r.status} /> }, { head: 'Walk-in', cell: (r) => (r.isWalkIn ? 'Yes' : ''), width: '0.6fr' },
              ]} />
              <div className="actions" style={{ paddingTop: 12 }}>
                <Btn small disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>‹ Previous</Btn>
                <span className="sub">{d.total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE, d.total)} of {d.total}</span>
                <Btn small disabled={offset + PAGE >= d.total} onClick={() => setOffset(offset + PAGE)}>Next ›</Btn>
              </div>
            </>
          )}</Load>
        </Card>
      </div>
      {open && <RiderDialog riderId={open} onClose={() => setOpen(null)} onChanged={list.reload} />}
      {adding && (
        <FormDialog title="New rider" submit="Create rider" onClose={() => setAdding(false)} onDone={() => { setAdding(false); list.reload(); }}
          fields={[
            { name: 'fullName', label: 'Name', type: 'text', required: true },
            { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
            { name: 'weightKg', label: 'Weight (kg)', type: 'number', min: 10, required: true, hint: 'Needed to choose a suitable horse.' },
            { name: 'parentName', label: 'Parent name', type: 'text', required: true, showIf: minor },
            { name: 'parentPhone', label: 'Parent phone', type: 'tel', required: true, showIf: minor },
            { name: 'parentEmail', label: 'Parent email', type: 'email', required: true, showIf: minor, hint: 'The parent signs in online with this email.' },
            { name: 'phone', label: 'Phone', type: 'tel', required: true, showIf: adult },
            { name: 'email', label: 'Email', type: 'email', showIf: adult, hint: 'Needed for online access.' },
          ]}
          onSubmit={async (v) => {
            const who = `${String(v.fullName).trim().toLowerCase()}|${String(v.dateOfBirth)}`;
            const text = (k: string) => String(v[k] ?? '').trim();
            const phone = (k: string) => text(k).replace(/[ ()-]/g, '');
            const missing = (minor(v) ? ['parentName', 'parentPhone', 'parentEmail'] : ['phone']).filter((k) => !text(k));
            if (!text('fullName') || !text('dateOfBirth') || !text('weightKg') || missing.length) throw new Error('Please fill in every field marked with a star.');
            try {
              const made = await post<{ id: string }>('/riders', {
                branchId, fullName: v.fullName, dateOfBirth: v.dateOfBirth, weightKg: Number(v.weightKg), confirmDuplicate: duplicate.current === who,
                ...(minor(v)
                  ? { parent: { name: text('parentName'), email: text('parentEmail'), phone: phone('parentPhone') } }
                  : { isWalkIn: !text('email'), phone: phone('phone'), ...(text('email') ? { email: text('email') } : {}) }),
              });
              duplicate.current = '';
              setOpen(made.id);
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) { duplicate.current = who; throw new Error(`${e.message} Press "Create rider" again to save a second profile.`, { cause: e }); }
              throw e;
            }
          }} />
      )}
    </>
  );
}
