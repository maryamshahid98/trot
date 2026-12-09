import { useState } from 'react';
import { api, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ASSIGNABLE_ROLES, LOCALE, MANAGER_ROLES, ROLE_RANK, SHOW } from '../constants';
import type { Role } from '../constants';
import { useBranch } from '../lib/branch';
import { fmtDateTime, label, zonedToIso } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Btn, Card, Confirm, Load, PageHead, Table, Tabs, More, Pager, Avatar } from '../ui/kit';
import { opts } from '../ui/pickers';
import { StaffProfileDialog } from './StaffProfile';
import { RemoveStaffDialog } from './RemoveStaff';
import { tr } from '../i18n';

interface Account { id: string; fullName: string; email: string; phone: string | null; role: string; status: string; branchIds?: string[] }
interface Leave { id: string; staffId: string; staffName?: string; status: string; from: number; to: number; reason?: string | null }
type F = null | 'new' | 'leave' | { role: Account } | { status: Account } | { reset: Account } | { mfa: Account } | { branches: Account } | { decide: Leave } | { cancel: Leave } | { profile: Account } | { edit: Account } | { remove: Account } | { restore: Account };

export function Staff() {
  const { user, branches, can } = useAuth();
  const { branchId, branch } = useBranch();
  const role = user!.role as Role;
  const manager = MANAGER_ROLES.includes(role);
  const seesAccounts = can('GET /accounts');
  const myRank = ROLE_RANK[user!.title ?? role] ?? 0;
  const roleOptions = opts(ASSIGNABLE_ROLES.filter((r) => ROLE_RANK[r] < myRank));
  const canManage = (a: Account) => a.id !== user!.id && (ROLE_RANK[a.role] ?? 0) < myRank;
  const [tab, setTab] = useState<'accounts' | 'leave'>(seesAccounts ? 'accounts' : 'leave');
  const [f, setF] = useState<F>(null);
  const [q, setQ] = useState('');
  const [removed, setRemoved] = useState(false);
  const [offset, setOffset] = useState(0);
  const accounts = useQuery<{ total: number; accounts: Account[] }>(seesAccounts && tab === 'accounts' && branchId ? `/accounts${qs({ branchId, q: q.trim(), staff: 'true', ...(removed ? { status: 'deleted' } : {}), limit: 25, offset })}` : null);
  const leave = useQuery<{ leave: Leave[] }>(SHOW.staffLeave && tab === 'leave' ? `/staff-leave` : null);
  const reload = () => { accounts.reload(); leave.reload(); setF(null); };
  const branchOpts = branches.map((b) => ({ value: b.id, label: b.name }));

  return (
    <>
      <PageHead title="Staff" sub={branch?.name} actions={tab === 'accounts' && can('POST /accounts') ? <Btn kind="primary" onClick={() => setF('new')}>New account</Btn> : SHOW.staffLeave && tab === 'leave' && can('POST /staff-leave') ? <Btn kind="primary" onClick={() => setF('leave')}>Request leave</Btn> : undefined} />
      <div className="page">
        <Tabs tabs={[...(seesAccounts ? [{ id: 'accounts' as const, label: 'Staff accounts' }] : []), ...(SHOW.staffLeave ? [{ id: 'leave' as const, label: 'Leave requests' }] : [])]} value={tab} onChange={setTab} />
        {tab === 'accounts' && seesAccounts && (
          <Card flex>
            <div className="filters"><input aria-label="Search accounts" placeholder="Search by name or email" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} /><label className="check"><input type="checkbox" checked={removed} onChange={(e) => { setRemoved(e.target.checked); setOffset(0); }} /><span>{tr('Only removed staff')}</span></label></div>
            <Load q={accounts}>{(d) => <><Table rowKey={(a) => a.id} rows={d.accounts} empty="No accounts." cols={[
              { head: 'Name', cell: (a) => <span className="who"><Avatar name={a.fullName ?? '?'} /><b>{a.fullName}</b></span>, width: '1.4fr' }, { head: 'Email', cell: (a) => a.email, width: '1.6fr' }, { head: 'Role', cell: (a) => label(a.role), width: '0.8fr' }, { head: 'Status', cell: (a) => <Badge value={a.status === 'deleted' ? 'removed' : a.status} />, width: '0.8fr' },
              { head: '', width: '3.4fr', right: true, cell: (a) => a.role === 'customer' || !can('PATCH /accounts/:') ? null : !canManage(a) ? <span className="sub">{tr(a.id === user!.id ? 'Your own account' : 'Only a higher role can change this account')}</span> : (
                <More dots items={a.status === 'deleted' ? [can('POST /accounts/:/restore') && { label: 'Restore', onClick: () => setF({ restore: a }) }] : [{ label: 'Edit details', onClick: () => setF({ edit: a }) }, { label: 'Role', onClick: () => setF({ role: a }) }, SHOW.qualifications && a.role === 'coach' && can('PUT /staff/:/profile') && { label: 'Qualifications', onClick: () => setF({ profile: a }) }, { label: 'Status', onClick: () => setF({ status: a }) }, { label: 'Reset password', onClick: () => setF({ reset: a }) }, can('POST /accounts/:/remove') && { label: 'Remove', onClick: () => setF({ remove: a }) }]} />
              ) },
            ]} /><Pager offset={offset} page={25} total={d.total} onChange={setOffset} /></>}</Load>
          </Card>
        )}
        {tab === 'leave' && (
          <Card flex><Load q={leave}>{(d) => <Table rowKey={(l) => l.id} rows={d.leave} empty="No leave requests." cols={[
            { head: 'Who', cell: (l) => <b>{l.staffName ?? l.staffId}</b> }, { head: 'From', cell: (l) => fmtDateTime(l.from) }, { head: 'To', cell: (l) => fmtDateTime(l.to) }, { head: 'Status', cell: (l) => <Badge value={l.status} /> }, { head: 'Reason', cell: (l) => l.reason ?? '' },
            { head: '', right: true, width: '1.6fr', cell: (l) => (
              <span className="actions">{can('POST /staff-leave/:/decision') && l.status === 'requested' && <Btn small kind="primary" onClick={() => setF({ decide: l })}>Decide</Btn>}{can('DELETE /staff-leave/:') && (l.staffId === user!.id || manager) && l.status !== 'rejected' && <Btn small kind="danger" onClick={() => setF({ cancel: l })}>Cancel</Btn>}</span>
            ) },
          ]} />}</Load></Card>
        )}
      </div>

      {typeof f === 'object' && f && 'profile' in f && <StaffProfileDialog id={f.profile.id} name={f.profile.fullName} onClose={() => setF(null)} />}
      {f === 'new' && <FormDialog done="Staff account added" title="New staff account" onClose={() => setF(null)} onDone={reload} initial={{ role: 'coach', locale: LOCALE.EN, branchIds: branchId ? [branchId] : [] }} fields={[
        { name: 'fullName', label: 'Full name', type: 'text', required: true }, { name: 'email', label: 'Email', type: 'email', required: true }, { name: 'phone', label: 'Phone', type: 'tel', hint: 'Digits, with an optional leading +' },
        { name: 'role', label: 'Role', type: 'select', required: true, options: roleOptions }, { name: 'branchIds', label: 'Branches', type: 'checks', options: branchOpts },
        { name: 'password', label: 'Starting password', type: 'password', required: true, hint: 'At least 12 characters. They should change it after first sign-in.' },
      ]} onSubmit={(v) => post('/accounts', { fullName: v.fullName, email: v.email, ...(v.phone ? { phone: v.phone } : {}), role: v.role, branchIds: v.branchIds, password: v.password, locale: v.locale })} />}
      {typeof f === 'object' && f && 'edit' in f && <FormDialog done="Staff details saved" title={`Edit details: ${f.edit.fullName}`} onClose={() => setF(null)} onDone={reload} initial={{ fullName: f.edit.fullName, email: f.edit.email, phone: f.edit.phone ?? '' }} fields={[
        { name: 'fullName', label: 'Full name', type: 'text', required: true }, { name: 'email', label: 'Email', type: 'email', required: true, hint: 'They sign in with this email. It must not belong to another account.' }, { name: 'phone', label: 'Phone', type: 'tel', hint: 'Digits, with an optional leading +. Leave empty for none.' },
      ]} onSubmit={(v) => api('PATCH', `/accounts/${f.edit.id}`, { fullName: v.fullName, email: v.email, phone: v.phone ? v.phone : null })} />}
      {typeof f === 'object' && f && 'remove' in f && <RemoveStaffDialog person={f.remove} onClose={() => setF(null)} onDone={reload} />}
      {typeof f === 'object' && f && 'restore' in f && <Confirm done="Staff member restored" title={`Restore: ${f.restore.fullName}?`} text="They can sign in again with their old password, with the same role. Their arenas are not given back: add them to the arenas again." onClose={() => setF(null)} onDone={reload} action={() => post(`/accounts/${f.restore.id}/restore`)} />}
      {typeof f === 'object' && f && 'role' in f && <FormDialog done="Staff role updated" title={`Role: ${f.role.fullName}`} onClose={() => setF(null)} onDone={reload} initial={{ role: f.role.role }} fields={[{ name: 'role', label: 'Role', type: 'select', required: true, options: roleOptions, hint: 'You can give roles below your own.' }, { name: 'reason', label: 'Reason', type: 'text' }]} onSubmit={(v) => post(`/accounts/${f.role.id}/role`, { role: v.role, ...(v.reason ? { reason: v.reason } : {}) })} />}
      {typeof f === 'object' && f && 'status' in f && <FormDialog done="Staff status updated" title={`Status: ${f.status.fullName}`} onClose={() => setF(null)} onDone={reload} initial={{ status: f.status.status }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: opts(['active', 'locked']) }, { name: 'reason', label: 'Reason', type: 'text' }]} onSubmit={(v) => post(`/accounts/${f.status.id}/status`, { status: v.status, ...(v.reason ? { reason: v.reason } : {}) })} />}
      {typeof f === 'object' && f && 'mfa' in f && (
        <Confirm done="Two-step sign-in reset" title={`Reset two-step sign-in: ${f.mfa.fullName}`} danger onClose={() => setF(null)} onDone={reload}
          text="For someone who lost their phone and their recovery codes. Their authenticator and recovery codes are removed and their sign-ins end. If their role must use two-step sign-in, they set it up again next time they sign in."
          action={() => post(`/accounts/${f.mfa.id}/mfa/reset`)} />
      )}
      {typeof f === 'object' && f && 'reset' in f && <FormDialog done="New password saved" title={`New password: ${f.reset.fullName}`} onClose={() => setF(null)} onDone={reload} fields={[{ name: 'newPassword', label: 'New password', type: 'password', required: true, hint: 'At least 12 characters. All their sessions are signed out.' }]} onSubmit={(v) => post(`/accounts/${f.reset.id}/reset-password`, { newPassword: v.newPassword })} />}
      {typeof f === 'object' && f && 'branches' in f && <FormDialog done="Staff branches updated" title={`Branches: ${f.branches.fullName}`} onClose={() => setF(null)} onDone={reload} initial={{ branchIds: f.branches.branchIds ?? [] }} fields={[{ name: 'branchIds', label: 'Branches', type: 'checks', options: branchOpts }]} onSubmit={(v) => api('PUT', `/accounts/${f.branches.id}/branches`, { branchIds: v.branchIds })} />}
      {f === 'leave' && <FormDialog done="Leave request sent" title="Request leave" onClose={() => setF(null)} onDone={reload} fields={[{ name: 'from', label: 'From', type: 'datetime', required: true }, { name: 'to', label: 'To', type: 'datetime', required: true }, { name: 'reason', label: 'Reason', type: 'text' }]} onSubmit={(v) => post('/staff-leave', { from: zonedToIso(String(v.from)), to: zonedToIso(String(v.to)), ...(v.reason ? { reason: v.reason } : {}) })} />}
      {typeof f === 'object' && f && 'decide' in f && <FormDialog done="Leave decision saved" title="Decide leave" onClose={() => setF(null)} onDone={reload} initial={{ decision: 'approve' }} fields={[{ name: 'decision', label: 'Decision', type: 'select', required: true, options: [{ value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Reject' }] }, { name: 'reason', label: 'Reason', type: 'text' }]} onSubmit={(v) => post(`/staff-leave/${f.decide.id}/decision`, { decision: v.decision, ...(v.reason ? { reason: v.reason } : {}) })} />}
      {typeof f === 'object' && f && 'cancel' in f && <Confirm done="Leave cancelled" title="Cancel this leave?" text="" danger onClose={() => setF(null)} onDone={reload} action={() => api('DELETE', `/staff-leave/${f.cancel.id}`)} />}
    </>
  );
}
