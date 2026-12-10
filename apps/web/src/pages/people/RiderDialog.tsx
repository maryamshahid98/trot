import { attendanceOf } from '../../lib/attendance';
import type { ReactNode } from 'react';
import { BookSlots } from '../BookSlots';
import { PlanBooking } from '../PlanBooking';
import { useState } from 'react';
import { api, fetchFile, post, uploadFile } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { DOC_KINDS, NO_MEDICAL_TITLES, OFFICE_METHODS, PACKAGE_STATUSES_SETTABLE, RIDER_STATUSES, SHOW } from '../../constants';
import { tr } from '../../i18n';
import type { Role } from '../../constants';
import { useBranch } from '../../lib/branch';
import { fmtDate, fmtTime, label, money, toMinor } from '../../lib/format';
import { ChangeLevel } from './ChangeLevel';
import { EditParent, EditRider } from './EditRider';
import type { ParentAccount } from './EditRider';
import { GuardianDialog } from './GuardianDialog';
import { PreferencesDialog } from '../MessageSettings';
import { asValues, textOrNull } from '../../lib/form';
import { errorText } from '../../lib/useApi';
import { PackCounts } from '../../ui/PackCounts';
import { qs, useQuery } from '../../lib/useApi';
import type { PackageType, RideType, RiderDetail } from '../../lib/types';
import { includedRide, ridesFor } from '../../lib/packageRides';
import { FormDialog } from '../../ui/FormDialog';
import { PayPackage } from '../PayPackage';
import { Badge, Btn, Card, Confirm, Load, Modal, Table, Tabs, useAct, More, Paged, Avatar } from '../../ui/kit';
import { opts } from '../../ui/pickers';
import { AccountPanel } from '../Invoices';

interface Doc { id: string; kind: string; status: string; signedAt: string | null; expiresAt: string | null; waiverVersion?: string | null; rejectedReason?: string | null; hasFile?: boolean; fileName?: string | null; fileType?: string | null; fileSize?: number | null }

const MAX_FILE_BYTES = 5 * 1024 * 1024; // the server's default limit; the server is the one that enforces it
const FILE_ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
const fileProblem = (f: File | null): string | null => (f && f.size > MAX_FILE_BYTES ? 'That file is over 5 MB. Choose a smaller scan or photo.' : null);

/** A file picker for the form dialogs. The file is kept by the caller, so the dialog's own answers stay simple text. */
function FilePick({ file, onPick }: { file: File | null; onPick: (f: File | null) => void }) {
  const problem = fileProblem(file);
  return (
    <div className="field">
      <label htmlFor="doc-file">Scan or photo (PDF, JPEG or PNG, up to 5 MB)</label>
      <input id="doc-file" type="file" accept={FILE_ACCEPT} onChange={(e) => onPick(e.target.files?.[0] ?? null)} />
      {problem && <span className="error" role="alert">{problem}</span>}
    </div>
  );
}
interface Progress {
  level: string; ratingMax: number;
  history: { fromLevel: string | null; toLevel: string; reason: string; changedAt: string; changedBy: string | null }[];
  assessments: { id: string; fromLevel: string; targetLevel: string; status: string; decidedAt: string | null; ratings: { skillName: string; rating: number }[] }[];
}
interface Guardian { accountId: string; fullName: string | null; email: string | null; phone: string | null; loginAllowed: boolean; relationship: string | null; hasAuthority: boolean; isPrimary: boolean; isBilling: boolean; isEmergency: boolean }
const guardianRoles = (g: Guardian) => [g.hasAuthority ? 'Authority' : null, g.isPrimary ? 'Primary' : null, g.isBilling ? 'Billing' : null, g.isEmergency ? 'Emergency' : null].filter(Boolean).join(', ') || 'None';
interface Pkg { number: string; levels: string[]; defaultRideTypeId: string | null; id: string; status: string; name: string; balance: number; priceMinor: number; discountMinor: number; purchasedAt: string; validUntil: string | null; totalMinor: number; paidMinor: number; dueMinor: number; ridesTotal: number; ridesUnlocked: number; booked: number; used: number; inUse: boolean }
interface Ledger { entries: { id: string; delta: number; reason: string; note: string | null; at: string; riderName: string | null; rideType: string | null; startsAt: string | null; bookingNumber: string | null }[]; balance: number }
type Dlg = null | { book: Pkg } | { plan: Pkg } | 'edit' | 'status' | 'level' | 'doc' | 'addGuardian' | 'sell' | 'sessions' | { attach: Doc } | { view: { name: string; url: string | null } } | { reject: Doc } | { removeG: Guardian } | { editG: Guardian } | { editParent: ParentAccount } | { prefs: Guardian } | { ledger: Pkg } | { adjust: Pkg } | { pstatus: Pkg } | { payPkg: Pkg };

/** How old someone is today, from a date of birth written as 2012-01-18. */
const ageOf = (dob: string): number => {
  const [y, m, d] = dob.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return 0;
  const now = new Date();
  return now.getFullYear() - y - (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d) ? 1 : 0);
};
/** 2012-01-18 as "18 Jan 2012". */
const born = (dob: string): string => { const [y, m, d] = dob.slice(0, 10).split('-').map(Number); return y && m && d ? new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : dob; };

export function RiderDialog({ riderId, onClose, onChanged }: { riderId: string; onClose: () => void; onChanged: () => void }) {
  const { user, can } = useAuth();
  const { branchId, currency } = useBranch();
  const role = user!.role as Role;
  const act = useAct();
  const seesGuardians = can('GET /riders/:/guardians');
  const medical = !NO_MEDICAL_TITLES.includes(user!.title ?? role);
  const [tab, setTab] = useState<'profile' | 'guardians' | 'bookings' | 'documents' | 'packages' | 'account' | 'progress'>('profile');
  const [dlg, setDlg] = useState<Dlg>(null);
  const r = useQuery<RiderDetail>(`/riders/${riderId}`);
  const guardians = useQuery<{ guardians: Guardian[] }>(tab === 'guardians' && seesGuardians ? `/riders/${riderId}/guardians` : null);
  const docs = useQuery<{ documents: Doc[] }>(tab === 'documents' ? `/riders/${riderId}/documents` : null);
  const pkgs = useQuery<{ packages: Pkg[] }>(tab === 'packages' ? `/riders/${riderId}/packages` : null);
  // A rider holds one package at a time: the next is sold once this one is used up.
  const inUse = pkgs.data?.packages.find((k) => k.inUse);
  const progress = useQuery<Progress>(tab === 'progress' ? `/riders/${riderId}/progress` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(tab === 'packages' && branchId ? `/ride-types${qs({ branchId })}` : null);
  const types = useQuery<{ packageTypes: PackageType[] }>(dlg === 'sell' && branchId ? `/package-types${qs({ branchId })}` : null);
  const [pick, setPick] = useState<File | null>(null);
  const openFile = (k: Doc) => void act(async () => {
    const { blob, type } = await fetchFile(`/documents/${k.id}/file`);
    const url = URL.createObjectURL(blob);
    if (type.startsWith('image/')) setDlg({ view: { name: k.fileName ?? 'Document', url } });
    else { // a PDF is saved to the device: a tab opened from here would have to obey this site's strict security rules
      const a = document.createElement('a');
      a.href = url;
      a.download = k.fileName ?? 'document.pdf';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  });
  // Bumped after booking, so the Bookings tab is read again.
  const [booked, setBooked] = useState(0);
  const reloadAll = () => { r.reload(); guardians.reload(); docs.reload(); pkgs.reload(); onChanged(); };
  const done = () => { setDlg(null); reloadAll(); };
  const d = r.data;

  return (
    <Modal title={d?.fullName ?? 'Rider'} onClose={onClose} wide>
      {d && (
        <div className="rider-head">
          <Avatar name={d.fullName} />
          <div className="rider-who">
            <span className="sub">{label(d.level)} · {ageOf(d.dateOfBirth)} {tr('years')}</span>
            <Badge value={d.status} />
          </div>
          <div className="actions">
            {can('PATCH /riders/:') && <Btn small onClick={() => setDlg('edit')}>Edit</Btn>}
            <More items={[can('POST /riders/:/level') && { label: 'Change level', onClick: () => setDlg('level') }, can('POST /riders/:/status') && { label: 'Change status', onClick: () => setDlg('status') }, can('POST /riders/:/login') && !!d?.accountId && { label: d.loginAllowed ? 'Stop login' : 'Allow login', onClick: () => void act(async () => { await post(`/riders/${riderId}/login`, { accountId: d.accountId, allowLogin: !d.loginAllowed }); r.reload(); }, d.loginAllowed ? 'Login stopped' : 'Login allowed') }, can('POST /riders/:/login-email') && !!d?.accountId && !!d.loginAllowed && !!d.loginEmail && { label: 'Send login email again', onClick: () => void act(() => post(`/riders/${riderId}/login-email`, { accountId: d.accountId }), 'Login email sent') }]} />
          </div>
        </div>
      )}
      <div className="subtabs" style={{ paddingBottom: 12 }}>
        <Tabs tabs={[{ id: 'profile', label: 'Profile' }, ...(seesGuardians ? [{ id: 'guardians' as const, label: 'Guardians' }] : []), { id: 'bookings', label: 'Bookings' }, ...(SHOW.documents && medical && can('GET /riders/:/documents') ? [{ id: 'documents' as const, label: 'Documents' }] : []), ...(can('GET /riders/:/packages') ? [{ id: 'packages' as const, label: 'Packages' }] : []), ...(can('GET /riders/:/account') ? [{ id: 'account' as const, label: 'Account' }] : []), ...(SHOW.progress ? [{ id: 'progress' as const, label: 'Progress' }] : [])]} value={tab} onChange={setTab} />
      </div>

      {tab === 'profile' && <Load q={r}>{(x) => {
        const hide = tr('Not shown to your role');
        const groups: { title: string; rows: [string, ReactNode][] }[] = [
          { title: 'About', rows: [['DOB', born(x.dateOfBirth)], ['Walk-in', x.isWalkIn ? 'Yes' : null], ['Booking limited', x.restrictedFrom || x.restrictedUntil ? `${x.restrictedFrom ? `${tr('from')} ${x.restrictedFrom} ` : ''}${x.restrictedUntil ? `${tr('until')} ${x.restrictedUntil}` : ''}` : null]] },
          { title: 'Contact', rows: [['Emergency contact', x.emergencyContact ? `${x.emergencyContact.name}, ${x.emergencyContact.phone}` : null], ['Mobile Number', x.phone], ['Email', x.email]] },
          ...(SHOW.riderDetails ? [
            { title: 'Health', rows: [['Medical notes', medical ? x.medicalNotes : hide], ['Allergies', medical ? x.allergies : hide], ['Height', x.heightCm ? `${x.heightCm} cm` : null], ['Restrictions', x.restrictions]] as [string, ReactNode][] },
            { title: 'Riding', rows: [['Riding experience', x.ridingExperience], ['Preferences', x.preferences]] as [string, ReactNode][] },
          ] : []),
        ];
        return (
          <>
            <div className="row">
              <div className="stat indigo"><span className="stat-l">{tr('Skill Level')}</span><span className="stat-v">{label(x.level)}</span></div>
              <div className="stat"><span className="stat-l">{tr('Age')}</span><span className="stat-v">{ageOf(x.dateOfBirth)}</span><span className="stat-s">{tr('years')}</span></div>
              <div className="stat"><span className="stat-l">{tr('Weight')}</span><span className="stat-v">{x.weightKg ?? '—'}</span><span className="stat-s">{x.weightKg ? 'kg' : ''}</span></div>
            </div>
            <div className="rules tight">
              {groups.map((g) => ({ ...g, rows: g.rows.filter(([, v]) => v !== null && v !== undefined && v !== '') })).filter((g) => g.rows.length).map((g) => (
                <section key={g.title} className="card rule-card">
                  <div className="card-head"><h2 className="card-title">{tr(g.title)}</h2></div>
                  <ul className="rule-list">
                    {g.rows.map(([k, v]) => <li key={k}><span className="rule-t"><b>{tr(k)}</b></span><span className="club-v">{v}</span></li>)}
                  </ul>
                </section>
              ))}
            </div>
          </>
        );
      }}</Load>}

      {tab === 'guardians' && seesGuardians && (
        <Card title="Guardians" actions={can('POST /riders/:/guardians') ? <Btn small kind="primary" onClick={() => setDlg('addGuardian')}>Add guardian</Btn> : undefined}>
          <Load q={guardians}>{(g) => <Table rowKey={(x) => x.accountId} rows={g.guardians} empty="No guardian linked." cols={[
            { head: 'Name', cell: (x) => <span><b>{x.fullName}</b>{x.relationship ? <><br /><span className="sub">{x.relationship}</span></> : null}</span> }, { head: 'Contact', cell: (x) => [x.phone, x.email].filter(Boolean).join(', '), width: '1.4fr' }, { head: 'Marked as', cell: guardianRoles, width: '1.4fr' }, { head: 'Login', cell: (x) => (x.loginAllowed ? tr('Yes') : tr('No')), width: '0.6fr' },
            { head: '', cell: (x) => <span className="actions">{can('PATCH /riders/:/account') && <Btn small onClick={() => setDlg({ editParent: x })}>Edit parent</Btn>}<More items={[can('PATCH /riders/:/guardians/:') && { label: 'Relationship and roles', onClick: () => setDlg({ editG: x }) }, can('PUT /notifications/customers/:/preferences') && { label: 'Messages', onClick: () => setDlg({ prefs: x }) }, can('POST /riders/:/login') && { label: x.loginAllowed ? 'Stop login' : 'Allow login', onClick: () => void act(async () => { await post(`/riders/${riderId}/login`, { accountId: x.accountId, allowLogin: !x.loginAllowed }); guardians.reload(); }, x.loginAllowed ? 'Login stopped' : 'Login allowed') }, can('POST /riders/:/login-email') && x.loginAllowed && !!x.email && { label: 'Send login email again', onClick: () => void act(() => post(`/riders/${riderId}/login-email`, { accountId: x.accountId }), 'Login email sent') }, can('DELETE /riders/:/guardians/:') && { label: 'Remove', danger: true, onClick: () => setDlg({ removeG: x }) }]} /></span>, right: true, width: '1.2fr' },
          ]} />}</Load>
        </Card>
      )}

      {tab === 'bookings' && (
        <>
          {/* Several slots in one go, paid at the desk or from a package. */}
          {can('POST /slots/:/bookings') && d && <div className="actions" style={{ paddingBottom: 12 }}><Btn small kind="primary" onClick={() => setDlg('sessions')}>Book sessions</Btn></div>}
          <History key={booked} riderId={riderId} />
        </>
      )}
      {dlg === 'sessions' && d && <BookSlots rider={{ id: riderId, fullName: d.fullName }} onClose={() => setDlg(null)} onDone={() => { setBooked((n) => n + 1); done(); }} />}

      {tab === 'documents' && (
        <Card title="Medical form, waiver and permissions" actions={can('POST /riders/:/documents') ? <Btn small kind="primary" onClick={() => setDlg('doc')}>Record a document</Btn> : undefined}>
          <Load q={docs}>{(x) => <Table rowKey={(k) => k.id} rows={x.documents} empty="No documents yet." cols={[
            { head: 'Document', cell: (k) => <span><b>{label(k.kind)}</b>{k.waiverVersion ? <span className="sub"> version {k.waiverVersion}</span> : null}</span> }, { head: 'Status', cell: (k) => <Badge value={k.status} /> },
            { head: 'Signed', cell: (k) => (k.signedAt ? fmtDate(k.signedAt) : '') }, { head: 'Expires', cell: (k) => (k.expiresAt ? fmtDate(k.expiresAt) : '') },
            { head: 'File', cell: (k) => (k.hasFile ? (can('GET /documents/:/file') ? <Btn small onClick={() => openFile(k)}>{k.fileType === 'application/pdf' ? 'Download' : 'View'}</Btn> : null) : can('PUT /documents/:/file') ? <Btn small onClick={() => { setPick(null); setDlg({ attach: k }); }}>Attach file</Btn> : null) },
            { head: '', width: '1.6fr', right: true, cell: (k) => can('POST /documents/:/verify') && k.status === 'submitted' ? (
              <span className="actions"><Btn small kind="primary" onClick={() => void act(() => post(`/documents/${k.id}/verify`), 'Document verified').then((ok) => ok && reloadAll())}>Verify</Btn><Btn small kind="danger" onClick={() => setDlg({ reject: k })}>Reject</Btn></span>
            ) : null },
          ]} />}</Load>
        </Card>
      )}

      {tab === 'account' && can('GET /riders/:/account') && <AccountPanel riderId={riderId} />}
      {tab === 'progress' && (
        <Card title="Level history and assessments">
          <Load q={progress}>{(x) => (
            <>
              <p>Current level: <Badge value={x.level} /></p>
              <Table rowKey={(h) => `${h.changedAt}${h.toLevel}`} rows={x.history} empty="No changes yet." cols={[
                { head: 'When', cell: (h) => fmtDate(h.changedAt) },
                { head: 'Change', cell: (h) => (h.fromLevel ? `${label(h.fromLevel)} → ${label(h.toLevel)}` : `Started at ${label(h.toLevel)}`) },
                { head: 'Why', cell: (h) => label(h.reason) },
                { head: 'By', cell: (h) => h.changedBy ?? '' },
              ]} />
              <h3 className="card-title" style={{ padding: '16px 0 4px' }}>Assessments</h3>
              <Table rowKey={(a) => a.id} rows={x.assessments} empty="No assessments yet." cols={[
                { head: 'Date', cell: (a) => (a.decidedAt ? fmtDate(a.decidedAt) : '') },
                { head: 'Level', cell: (a) => `${label(a.fromLevel)} → ${label(a.targetLevel)}` },
                { head: 'Result', cell: (a) => <Badge value={a.status} /> },
                { head: 'Skills', width: '2fr', cell: (a) => (a.ratings.length ? a.ratings.map((s) => `${s.skillName} ${s.rating}/${x.ratingMax}`).join(' · ') : '') },
              ]} />
            </>
          )}</Load>
        </Card>
      )}      {tab === 'packages' && (
        <Card title="Rider Package" actions={can('POST /riders/:/packages') ? <Btn small kind="primary" disabled={!pkgs.data || !!inUse} onClick={() => setDlg('sell')}>Sell package</Btn> : undefined}>
          {inUse && can('POST /riders/:/packages') && <p className="note">{inUse.name}: {tr(inUse.dueMinor > 0 ? 'money is still owed. A new package can be sold once it is paid.' : 'not used up yet. A new package can be sold once it is used up.')}</p>}
          <Load q={pkgs}>{(x) => (x.packages.length ? (
            <div className="packs">{x.packages.map((k) => {
              const allTypes = rides.data?.rideTypes ?? [];
              const included = includedRide(allTypes, k);
              // Said only under "All rides": the rides that need a package of their own.
              const notFor = included ? [] : allTypes.filter((t) => t.active && !ridesFor(allTypes, k).includes(t));
              const usable = can('POST /slots/:/bookings') && k.status === 'active' && k.balance > 0;
              const amounts: [string, ReactNode][] = [
                ['Package Amt', money(k.priceMinor, currency)], ['Discount', k.discountMinor ? money(k.discountMinor, currency) : '—'], ['Total Amt', money(k.totalMinor, currency)],
                k.dueMinor ? ['Balance due', <b className="pack-due">{money(k.dueMinor, currency)}</b>] : ['Paid', money(k.paidMinor, currency)],
              ];
              return (
                <article className="pack" key={k.id}>
                  <header className="pack-head">
                    <div>
                      <div className="pack-name"><h3 className="card-title">{k.name}</h3><Badge value={k.status} /></div>
                      <div className="sub">{tr('Rider PackageID')}: {k.number} · {tr('Date')}: {fmtDate(k.purchasedAt)} · {k.validUntil ? `${tr('Valid until')} ${fmtDate(k.validUntil)}` : tr('No expiry')}</div>
                    </div>
                    <PackCounts left={k.balance} booked={k.booked} used={k.used} />
                  </header>
                  {rides.data && (
                    <div className="pack-use">
                      <span className="sub">{tr('Pays for')}</span>
                      <span className="pack-ride">{included ? included.name : tr('All rides')}{included && included.packageAdjust > 1 && <b>{included.packageAdjust} {tr('rides')}</b>}</span>
                      {notFor.length > 0 && <div className="sub pack-line">{tr('Not for')}: {notFor.map((t) => t.name).join(', ')}</div>}
                      {k.levels.length > 0 && <div className="sub pack-line">{tr('Levels')}: {k.levels.map(label).join(', ')} {tr('only')}</div>}
                    </div>
                  )}
                  <dl className="pack-facts">{amounts.map(([name, value]) => <div key={name}><dt>{tr(name)}</dt><dd>{value}</dd></div>)}</dl>
                  {k.dueMinor > 0 && <div className="sub">{tr('Paid')} {money(k.paidMinor, currency)}</div>}
                  <div className="pack-actions">
                    {can('POST /packages/:/payment') && k.dueMinor > 0 && <Btn small kind="primary" onClick={() => setDlg({ payPkg: k })}>Take payment</Btn>}
                    {usable && <Btn small kind="primary" onClick={() => setDlg({ book: k })}>Book sessions</Btn>}
                    {usable && <Btn small onClick={() => setDlg({ plan: k })}>Weekly plan</Btn>}
                    <span className="pack-more"><More items={[{ label: 'History', onClick: () => setDlg({ ledger: k }) }, can('POST /packages/:/adjust') && { label: 'Adjust', onClick: () => setDlg({ adjust: k }) }, can('POST /packages/:/status') && { label: 'Status', onClick: () => setDlg({ pstatus: k }) }]} /></span>
                  </div>
                </article>
              );
            })}</div>
          ) : <div className="empty">{tr('No packages.')}</div>)}</Load>
        </Card>
      )}

      {dlg === 'edit' && d && <EditRider rider={d} onClose={() => setDlg(null)} onDone={done} onEditParent={(p) => setDlg({ editParent: p })} />}
      {typeof dlg === 'object' && dlg && 'editParent' in dlg && <EditParent riderId={riderId} parent={dlg.editParent} onClose={() => setDlg(null)} onDone={done} />}
      {dlg === 'level' && d && <ChangeLevel rider={{ id: riderId, fullName: d.fullName, level: d.level }} onClose={() => setDlg(null)} onDone={done} />}
      {dlg === 'status' && d && <FormDialog done="Rider status updated" title="Change status" onClose={() => setDlg(null)} onDone={done} initial={{ status: d.status }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: opts(RIDER_STATUSES) }, { name: 'reason', label: 'Reason', type: 'text' },
        { name: 'from', label: 'Applies from', type: 'date', hint: 'Leave empty for now.', showIf: (v) => v.status === 'restricted' || v.status === 'suspended' }, { name: 'until', label: 'Applies until', type: 'date', hint: 'Leave empty for no end date.', showIf: (v) => v.status === 'restricted' || v.status === 'suspended' }]}
        onSubmit={(v) => { const limited = v.status === 'restricted' || v.status === 'suspended'; return post(`/riders/${riderId}/status`, { status: v.status, ...(v.reason ? { reason: v.reason } : {}), ...(limited && v.from ? { from: v.from } : {}), ...(limited && v.until ? { until: v.until } : {}) }); }} />}
      {typeof dlg === 'object' && dlg && 'prefs' in dlg && <PreferencesDialog accountId={dlg.prefs.accountId} name={dlg.prefs.fullName ?? ''} onClose={() => setDlg(null)} />}
      {typeof dlg === 'object' && dlg && 'editG' in dlg && <FormDialog done="Guardian details updated" title={`Guardian: ${dlg.editG.fullName}`} onClose={() => setDlg(null)} onDone={done} initial={asValues(dlg.editG, ['relationship', 'hasAuthority', 'isPrimary', 'isBilling', 'isEmergency'])}
        fields={[{ name: 'relationship', label: 'Relationship', type: 'text', hint: 'For example mother, father, driver.' }, { name: 'hasAuthority', label: 'Has authority to consent and book', type: 'checkbox' }, { name: 'isPrimary', label: 'Primary contact', type: 'checkbox' }, { name: 'isBilling', label: 'Billing contact', type: 'checkbox' }, { name: 'isEmergency', label: 'Emergency contact', type: 'checkbox' }]}
        onSubmit={(v) => api('PATCH', `/riders/${riderId}/guardians/${dlg.editG.accountId}`, { relationship: textOrNull(v.relationship), hasAuthority: v.hasAuthority === true, isPrimary: v.isPrimary === true, isBilling: v.isBilling === true, isEmergency: v.isEmergency === true })} />}
      {dlg === 'doc' && (
        <FormDialog done="Document recorded" title="Record a document" onClose={() => setDlg(null)} onDone={done}
          fields={[{ name: 'kind', label: 'Document', type: 'select', required: true, options: opts(DOC_KINDS) }, { name: 'signedAt', label: 'Signed on', type: 'date' }, { name: 'expiresAt', label: 'Expires on', type: 'date', hint: 'Medical forms expire. Leave blank if it does not.' }]}
          extra={<FilePick file={pick} onPick={setPick} />}
          onSubmit={async (v) => {
            const problem = fileProblem(pick);
            if (problem) throw new Error(problem);
            const made = await post<{ id: string }>(`/riders/${riderId}/documents`, { kind: v.kind, ...(v.signedAt ? { signedAt: new Date(`${v.signedAt}T00:00:00Z`).toISOString() } : {}), ...(v.expiresAt ? { expiresAt: new Date(`${v.expiresAt}T00:00:00Z`).toISOString() } : {}) });
            if (pick) {
              try { await uploadFile(`/documents/${made.id}/file`, pick); }
              catch (e) { reloadAll(); throw new Error(`The document was recorded, but its file could not be attached: ${errorText(e)} Use "Attach file" on the document to try again.`, { cause: e }); }
            }
          }} />
      )}
      {typeof dlg === 'object' && dlg && 'attach' in dlg && (
        <FormDialog done="File attached" title={`Attach a file: ${label(dlg.attach.kind)}`} submit="Attach" fields={[]} onClose={() => setDlg(null)} onDone={done}
          extra={<FilePick file={pick} onPick={setPick} />}
          onSubmit={async () => {
            if (!pick) throw new Error('Choose a file first.');
            const problem = fileProblem(pick);
            if (problem) throw new Error(problem);
            await uploadFile(`/documents/${dlg.attach.id}/file`, pick);
          }} />
      )}
      {typeof dlg === 'object' && dlg && 'view' in dlg && (
        <Modal title={dlg.view.name} onClose={() => { if (dlg.view.url) URL.revokeObjectURL(dlg.view.url); setDlg(null); }} wide>
          {dlg.view.url && <img src={dlg.view.url} alt={dlg.view.name} style={{ maxWidth: '100%', borderRadius: 12 }} />}
        </Modal>
      )}
      {typeof dlg === 'object' && dlg && 'reject' in dlg && <FormDialog done="Document rejected" title="Reject document" onClose={() => setDlg(null)} onDone={done} fields={[{ name: 'reason', label: 'Reason', type: 'text', required: true }]} onSubmit={(v) => post(`/documents/${dlg.reject.id}/reject`, { reason: v.reason })} />}
      {dlg === 'addGuardian' && <GuardianDialog riderId={riderId} onClose={() => setDlg(null)} onDone={done} />}
      {typeof dlg === 'object' && dlg && 'removeG' in dlg && <Confirm done="Guardian removed" title="Remove guardian?" text={dlg.removeG.fullName ?? ''} danger onClose={() => setDlg(null)} onDone={done} action={() => api('DELETE', `/riders/${riderId}/guardians/${dlg.removeG.accountId}`)} />}
      {typeof dlg === 'object' && dlg && 'book' in dlg && d && <BookSlots rider={{ id: riderId, fullName: d.fullName }} pkg={dlg.book} onClose={() => setDlg(null)} onDone={done} />}
      {typeof dlg === 'object' && dlg && 'plan' in dlg && d && <PlanBooking rider={{ id: riderId, fullName: d.fullName }} pkg={dlg.plan} onClose={() => setDlg(null)} onDone={done} />}
      {typeof dlg === 'object' && dlg && 'payPkg' in dlg && <PayPackage pkg={dlg.payPkg} currency={currency} onClose={() => setDlg(null)} onDone={done} />}
      {dlg === 'sell' && (
        <FormDialog done="Package sold and payment recorded" title="Sell a package" submit="Sell and take payment" onClose={() => setDlg(null)} onDone={done}
          fields={[{ name: 'packageTypeId', label: 'Package', type: 'select', required: true, options: (types.data?.packageTypes ?? []).filter((t) => t.active).map((t) => ({ value: t.id, label: `${t.name} · ${t.classes} rides · ${money(t.priceMinor - t.discountMinor, currency)}` })) }, { name: 'discount', label: 'Discount (AED, optional)', type: 'money', hint: 'Leave blank for the package’s own discount.' }, { name: 'amount', label: 'Amt Received (AED, optional)', type: 'money', hint: 'Leave blank to take the full total. Less is an installment.' }, { name: 'method', label: 'Mode of Payment', type: 'select', required: true, options: opts(OFFICE_METHODS) }]}
          initial={{ method: 'cash' }} onSubmit={(v) => post(`/riders/${riderId}/packages`, { packageTypeId: v.packageTypeId, method: v.method, ...(v.amount ? { amountMinor: toMinor(String(v.amount)) } : {}), ...(v.discount ? { discountMinor: toMinor(String(v.discount)) } : {}) })} />
      )}
      {typeof dlg === 'object' && dlg && 'ledger' in dlg && <LedgerDialog pkg={dlg.ledger} onClose={() => setDlg(null)} />}
      {typeof dlg === 'object' && dlg && 'adjust' in dlg && <FormDialog done="Package rides adjusted" title={`Adjust: ${dlg.adjust.name}`} onClose={() => setDlg(null)} onDone={done} fields={[{ name: 'delta', label: 'Rides to add (negative to remove)', type: 'number', required: true }, { name: 'reason', label: 'Reason', type: 'text', required: true }]} onSubmit={(v) => post(`/packages/${dlg.adjust.id}/adjust`, { delta: Number(v.delta), reason: v.reason })} />}
      {typeof dlg === 'object' && dlg && 'pstatus' in dlg && <FormDialog done="Package status updated" title={`Package status: ${dlg.pstatus.name}`} onClose={() => setDlg(null)} onDone={done} initial={{ status: 'active' }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: opts(PACKAGE_STATUSES_SETTABLE) }, { name: 'reason', label: 'Reason', type: 'text', required: true }]} onSubmit={(v) => post(`/packages/${dlg.pstatus.id}/status`, { status: v.status, reason: v.reason })} />}
    </Modal>
  );
}

function LedgerDialog({ pkg, onClose }: { pkg: Pkg; onClose: () => void }) {
  const q = useQuery<Ledger>(`/packages/${pkg.id}/ledger`);
  return (
    <Modal title={`History: ${pkg.name}`} onClose={onClose}>
      <Load q={q}>{(l) => (<>
        <p className="sub">{pkg.number} · {tr('Rides left')}: <b>{l.balance}</b></p>
        <Table rowKey={(e) => e.id} rows={[...l.entries].reverse()} empty="No history yet." cols={[
          { head: 'When', cell: (e) => <span className="nowrap">{fmtDate(e.at)}<br /><span className="sub">{fmtTime(e.at)}</span></span>, width: '1.1fr' },
          { head: 'Ride', width: '1.6fr', cell: (e) => (e.rideType
            ? <span><b>{e.rideType}</b><br /><span className="sub">{e.startsAt ? `${fmtDate(e.startsAt)}, ${fmtTime(e.startsAt)}` : ''}{e.bookingNumber ? ` · ${e.bookingNumber}` : ''}</span></span>
            : <span className="sub">{e.note ?? label(e.reason)}</span>) },
          { head: 'Rides', width: '0.6fr', cell: (e) => <b className={`ledger-delta ${e.delta > 0 ? 'plus' : 'minus'}`}>{e.delta > 0 ? `+${e.delta}` : `−${Math.abs(e.delta)}`}</b> },
          { head: 'Why', width: '0.9fr', cell: (e) => label(e.reason) },
          { head: 'Rider', cell: (e) => e.riderName ?? '—' },
        ]} />
      </>)}</Load>
    </Modal>
  );
}

interface HistoryRow { weekly: boolean; packageNumber: string | null; arena: string | null; rideType: string; number: string; attendance: string | null; outcome: string | null; notes: string | null; actualHorse: string | null; skills: string | null; id: string; status: string; payWith: string; title: string; startsAt: string; horse: string | null; cancelCause: string | null; consumedClass: boolean | null }

function History({ riderId }: { riderId: string }) {
  const q = useQuery<{ bookings: HistoryRow[] }>(`/riders/${riderId}/history`);
  return (
    <Card title="Bookings and attendance">
      <Load q={q}>{(d) => <Paged rows={d.bookings}>{(shown) => <Table rowKey={(b) => b.id} rows={shown} empty="No bookings yet." cols={[
        { head: 'Booking ID', cell: (b) => <span><b>{b.number}</b><br /><span className="sub">{b.packageNumber ?? label(b.payWith)}</span></span> },
        { head: 'Date', cell: (b) => <span className="nowrap">{fmtDate(b.startsAt)}</span>, width: '1.2fr' }, { head: 'Time', cell: (b) => <span className="nowrap">{fmtTime(b.startsAt)}</span>, width: '0.7fr' },
        { head: 'Ride Type', width: '1.3fr', cell: (b) => <span className="nowrap">{b.rideType}{(b.actualHorse ?? b.horse) ? <><br /><span className="sub">{tr('Horse')}: {b.actualHorse ?? b.horse}</span></> : null}</span> },
        { head: 'Arena', cell: (b) => <span className="nowrap">{b.arena ?? '—' }</span>},
        { head: 'Attendance Status', width: '1.4fr', cell: (b) => <span>{attendanceOf(b) ? label(attendanceOf(b)!) : '—'}{b.outcome || b.skills ? <><br /><span className="sub">{[b.outcome, b.skills ? `Skills: ${b.skills}` : null].filter(Boolean).join(' · ')}</span></> : null}{b.notes ? <><br /><span className="sub">{b.notes}</span></> : null}</span> },
        { head: 'Status', cell: (b) => <span><Badge value={b.status} />{b.weekly && <><br /><span className="sub">{tr('Weekly')}</span></>}{b.cancelCause ? <><br /><span className="sub">{tr('Cancelled by')}: {label(b.cancelCause)}</span></> : null}</span> },
      ]} />}</Paged>}</Load>
    </Card>
  );
}
