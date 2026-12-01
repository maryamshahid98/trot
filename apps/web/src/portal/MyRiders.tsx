import { useState } from 'react';
import { post, uploadFile } from '../api/client';
import { useBranch } from '../lib/branch';
import { label } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { Badge, Btn, Card, Load, Modal, PageHead, Table, useAct } from '../ui/kit';
import { FormDialog } from '../ui/FormDialog';
import type { FamilyRider } from './types';

interface Doc { id: string; kind: string; status: string; hasFile: boolean; waiverVersion: string | null; expiresAt: string | null }
interface Waiver { id: string; version: string; body: string }

/** Has this paper been sent (or accepted) and not run out? */
const inHand = (docs: Doc[], kind: string, now: number) =>
  docs.some((d) => d.kind === kind && (d.status === 'submitted' || d.status === 'verified') && (kind !== 'medical_form' || d.hasFile) && (!d.expiresAt || Date.parse(d.expiresAt) > now));

/** The three things a new rider needs, ticked off as they are done. */
function Steps({ docs, status, now }: { docs: Doc[]; status: string; now: number }) {
  const sent = (kind: string) => inHand(docs, kind, now);
  const steps = [
    { done: sent('medical_form'), text: 'Send the medical form' },
    { done: sent('waiver'), text: 'Accept the waiver' },
    { done: status === 'active', text: 'The club checks and approves (nothing for you to do)' },
  ];
  return (
    <div className="note">
      {steps.map((s, i) => <div key={s.text}>{s.done ? '✓' : `${i + 1}.`} {s.done ? <s>{s.text}</s> : <b>{s.text}</b>}</div>)}
    </div>
  );
}

function Documents({ rider, onClose }: { rider: FamilyRider; onClose: () => void }) {
  const { branchId } = useBranch();
  const act = useAct();
  const docs = useQuery<{ documents: Doc[] }>(`/riders/${rider.id}/documents`);
  const waivers = useQuery<{ versions: Waiver[] }>(branchId ? `/waiver-versions${qs({ branchId })}` : null);
  const [read, setRead] = useState(false);
  const [openedAt] = useState(() => Date.now());
  // Only what is still missing is asked for.
  const needs = (kind: string) => !!docs.data && !inHand(docs.data.documents, kind, openedAt);
  const current = waivers.data?.versions[0];

  const upload = (file: File) => act(async () => {
    const d = await post<{ id: string }>(`/riders/${rider.id}/documents`, { kind: 'medical_form' });
    await uploadFile(`/documents/${d.id}/file`, file);
  }, 'Medical form sent. The club will check it.').then(docs.reload);

  return (
    <Modal title={`Documents: ${rider.fullName}`} onClose={onClose} wide>
      <div className="form">
        {docs.data && <Steps docs={docs.data.documents} status={rider.status} now={openedAt} />}
        <Load q={docs}>{(d) => (
          <Table rowKey={(x) => x.id} rows={d.documents} empty="No documents yet." cols={[
            { head: 'Document', cell: (x) => <b>{label(x.kind)}</b> }, { head: 'Status', cell: (x) => <Badge value={x.status} /> },
          ]} />
        )}</Load>
        {needs('medical_form') && <div className="field">
          <label htmlFor="med">Medical form (PDF, JPEG or PNG)</label>
          <input id="med" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
        </div>}
        {needs('waiver') && <div className="field">
          <label>Waiver{current ? ` (version ${current.version})` : ''}</label>
          {current ? <div className="note" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>{current.body}</div> : <div className="note">You cannot accept the waiver online yet, because the club has not added it. Please sign it at the club office.</div>}
          {current && <label className="check"><input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />I have read this waiver and I accept it for this rider.</label>}
        </div>}
        {needs('waiver') && current && <div className="form-actions"><Btn kind="primary" disabled={!read} onClick={() => void act(() => post(`/riders/${rider.id}/documents`, { kind: 'waiver' }), 'Waiver sent. The club will check it.').then(() => { setRead(false); docs.reload(); })}>Accept waiver</Btn></div>}
      </div>
    </Modal>
  );
}

export function MyRiders() {
  const { branchId } = useBranch();
  const q = useQuery<{ riders: FamilyRider[] }>('/riders/mine');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<FamilyRider | null>(null);
  return (
    <>
      <PageHead title="My riders" actions={<Btn kind="primary" onClick={() => setAdding(true)}>Add rider</Btn>} />
      <div className="page">
        <Card flex>
          <Load q={q}>{(d) => (
            <Table rowKey={(r) => r.id} rows={d.riders} empty="Add yourself or your children to start booking." onRow={setOpen} cols={[
              { head: 'Rider', cell: (r) => <b>{r.fullName}</b> }, { head: 'Born', cell: (r) => r.dateOfBirth }, { head: 'Level', cell: (r) => label(r.level) }, { head: 'Status', cell: (r) => <Badge value={r.status} /> },
            ]} />
          )}</Load>
          <p className="sub">Click a rider’s name to send the medical form and accept the waiver. Once both are sent you can book: the place is held "In review" for up to 24 hours while the club checks them.</p>
        </Card>
      </div>
      {adding && (
        <FormDialog title="Add rider" onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); }} initial={{ relation: 'ward' }}
          fields={[
            { name: 'relation', label: 'Who is this?', type: 'select', required: true, options: [{ value: 'ward', label: 'My child' }, { value: 'self', label: 'Me' }] },
            { name: 'fullName', label: 'Full name', type: 'text', required: true },
            { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
            { name: 'contactName', label: 'Emergency contact name', type: 'text', required: true },
            { name: 'contactPhone', label: 'Emergency contact phone', type: 'tel', required: true },
            { name: 'medicalNotes', label: 'Medical notes', type: 'textarea' },
            { name: 'allergies', label: 'Allergies', type: 'textarea' },
          ]}
          onSubmit={(v) => post('/riders', {
            branchId, relation: v.relation, fullName: v.fullName, dateOfBirth: v.dateOfBirth,
            emergencyContact: { name: v.contactName, phone: v.contactPhone },
            ...(v.medicalNotes ? { medicalNotes: v.medicalNotes } : {}), ...(v.allergies ? { allergies: v.allergies } : {}),
          })} />
      )}
      {open && <Documents rider={open} onClose={() => { setOpen(null); q.reload(); }} />}
    </>
  );
}
