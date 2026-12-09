import { ClubView } from './ClubView';
import { RulesView } from './RulesView';
import { HorseLevels } from './HorseLevels';
import { ArenaSlots } from './ArenaSlots';
import { SkillLevels } from './SkillLevels';
import { useState } from 'react';
import { api, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { HORSE_SELECTION_MODES, LEVELS, OWNER_ONLY_POLICY, POLICY_FLAGS, POLICY_NUMBERS, ROLE, SHOW } from '../constants';
import { tr } from '../i18n';
import { POLICY_TEXT } from '../i18n/policy';
import { useBranch } from '../lib/branch';
import { dayStartIso, fmtDate, fmtDateTime, fromMinor, label, toMinor, zonedToIso } from '../lib/format';
import { asValues, given, textOrNull } from '../lib/form';
import { qs, useQuery } from '../lib/useApi';
import type { Arena } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { useStaff } from '../ui/pickers';
import type { FieldDef, Slot, Values } from '../ui/FormDialog';
import { Badge, Btn, Card, Confirm, Load, Modal, PageHead, Table, Tabs, useAct, More, toastAfterReload } from '../ui/kit';

type Policy = Record<string, number | boolean | string | null>;
interface Closure { id: string; from: number; to: number; reason: string }
interface AuditEntry { id: string; at: number; actorName: string | null; action: string; entity: string; entityId: string | null; entityName?: string | null; detail: Record<string, unknown> | null; source: string }
interface Organisation { logoUrl: string | null; defaultCurrency: string; defaultTimeZone: string; languages: string[]; name: string; legalName: string | null; taxNumber: string | null; address: string | null; phone: string | null; email: string | null }

const show = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'object' ? Object.entries(v as object).map(([k, x]) => `${words(k)}: ${show(x)}`).join('; ') : String(v));
const words = (k: string) => label(k.replace(/([A-Z])/g, '_$1').toLowerCase());
/** What changed, from what, to what, and why (AUD-001). */
function auditDetail(d: Record<string, unknown> | null): string {
  if (!d) return '';
  const out: string[] = [];
  const { from, to, changes, ...rest } = d;
  // Amounts are stored in minor units; show them as money.
  const val = (k: string, v: unknown) => (k.endsWith('Minor') && typeof v === 'number' ? fromMinor(v) : show(v));
  const name = (k: string) => words(k.replace(/Minor$/, ''));
  const pair = (k: string, a: unknown, b: unknown) => out.push(`${name(k)}: ${val(k, a)} → ${val(k, b)}`);
  if (changes && typeof changes === 'object' && !Array.isArray(changes)) for (const [k, v] of Object.entries(changes as Record<string, { from: unknown; to: unknown }>)) pair(k, v.from, v.to);
  if (from && to && typeof from === 'object' && typeof to === 'object') { for (const [k, v] of Object.entries(to as Record<string, unknown>)) if (show((from as Record<string, unknown>)[k]) !== show(v)) pair(k, (from as Record<string, unknown>)[k], v); }
  else if (from !== undefined || to !== undefined) pair('value', from, to);
  for (const [k, v] of Object.entries(rest)) if (v !== null && v !== undefined && !/Id$/.test(k)) out.push(`${name(k)}: ${val(k, v)}`);
  return out.join(' · ');
}

export function Admin({ scope = 'settings' }: { scope?: 'settings' | 'setup' }) {
  const { user, can } = useAuth();
  const { branchId, branch, currency } = useBranch();
  const owner = user!.role === ROLE.OWNER;
  const [tab, setTab] = useState<'club' | 'rules' | 'arenas' | 'horses' | 'waivers' | 'audit'>(scope === 'setup' ? 'arenas' : 'club');
  const [f, setF] = useState<null | 'club' | 'ahead' | 'branch' | 'newBranch' | 'rules' | 'newArena' | { edit: Arena } | { slots: Arena } | { closures: Arena } | { remove: Arena } | { drop: { arena: Arena; c: Closure } }>(null);
  const org = useQuery<Organisation>(tab === 'club' ? '/organisation' : null);
  const policy = useQuery<{ policy: Policy }>(branchId && (tab === 'rules' || tab === 'club') ? `/branches/${branchId}/policy` : null);
  const arenas = useQuery<{ arenas: Arena[] }>(branchId && tab === 'arenas' ? `/arenas${qs({ branchId })}` : null);
  const [olderThan, setOlderThan] = useState<number[]>([]);
  const audit = useQuery<{ entries: AuditEntry[]; nextBefore: number | null }>(branchId && tab === 'audit' ? `/audit-log${qs({ branchId, limit: 50, before: olderThan[olderThan.length - 1] })}` : null);
  const done = () => { setF(null); policy.reload(); arenas.reload(); };
  const act = useAct();
  const saveLogo = (file: File) => void act(async () => {
    if (file.size > 50_000) throw new Error('Choose a picture of 50 KB or less.');
    const url = await new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('The file could not be read.')); r.readAsDataURL(file); });
    await api('PATCH', '/organisation', { logoUrl: url });
    org.reload();
  }, 'Logo saved');

  const keys = [...POLICY_NUMBERS, ...POLICY_FLAGS].filter((k) => SHOW.waitlist || k !== 'waitlistOfferMinutes').filter((k) => owner || !(OWNER_ONLY_POLICY as readonly string[]).includes(k));
  const coaches = useStaff('coach');
  const arenaFields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', required: true },
    { name: 'supportedLevels', label: 'Skill Level', type: 'checks', hint: 'Only rides of these levels can be booked here.', options: LEVELS.map((l) => ({ value: l, label: label(l) })) },
    { name: 'maxCapacity', label: 'Capacity (riders in a class)', type: 'number', required: true, min: 1 },
    { name: 'coachIds', label: 'Coach', type: 'multiselect', options: coaches.nameOptions, blank: 'Any coach', hint: 'Slots here are led by one of these coaches, taking turns. Automatic slots need at least one.' },
    { name: 'kind', label: 'Arena Type', type: 'select', options: [{ value: 'indoor', label: 'Indoor' }, { value: 'outdoor', label: 'Outdoor' }], blank: 'Not set' },
    { name: 'surface', label: 'Surface', type: 'text' },
    { name: 'active', label: 'Status: active', type: 'checkbox' },
  ];
  // Timings are changed under "Timings" on the list, so a new arena only needs them to start with.
  const newArenaFields: FieldDef[] = [...arenaFields, { name: 'hours', label: 'Arena Timings', type: 'slots', hint: 'The same every day, for example 08:00 to 11:00 and again 16:00 to 22:00. A ride must end by closing time.' }];
  const ruleFields = (): FieldDef[] => [
    ...POLICY_NUMBERS.filter((k) => keys.includes(k)).map((k): FieldDef => ({ name: k, label: POLICY_TEXT[k].label, type: 'number', min: 0, hint: POLICY_TEXT[k].hint || undefined })),
    ...POLICY_FLAGS.filter((k) => keys.includes(k)).map((k): FieldDef => ({ name: k, label: POLICY_TEXT[k].label, type: 'checkbox', hint: POLICY_TEXT[k].hint || undefined })),
    { name: 'horseSelection', label: POLICY_TEXT.horseSelection.label, type: 'select', options: HORSE_SELECTION_MODES.map((m) => ({ value: m, label: label(m) })) },
  ];
  const ruleInitial = (p: Policy): Values => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? (k.endsWith('Minor') ? fromMinor(v) : String(v)) : v ?? ''])) as Values;
  const ruleBody = (v: Values) => {
    const body: Record<string, unknown> = {};
    for (const k of POLICY_NUMBERS) if (keys.includes(k) && v[k] !== undefined && v[k] !== '') body[k] = k.endsWith('Minor') ? toMinor(String(v[k])) : Number(v[k]);
    for (const k of POLICY_FLAGS) if (keys.includes(k)) body[k] = v[k] === true;
    if (v.horseSelection) body.horseSelection = v.horseSelection;
    return body;
  };

  return (
    <>
      <PageHead title={scope === 'setup' ? 'Arena Setup' : 'Equestrian Setup'} sub={branch?.name} actions={tab === 'club' ? <>{can('PATCH /branches/:') && <Btn onClick={() => setF('branch')}>Address and location</Btn>}{can('POST /branches') && <Btn onClick={() => setF('newBranch')}>New branch</Btn>}</> : tab === 'rules' && can('PATCH /branches/:/policy') ? <Btn kind="primary" onClick={() => setF('rules')}>Edit rules</Btn> : tab === 'arenas' && can('POST /arenas') ? <Btn kind="primary" onClick={() => setF('newArena')}>New arena</Btn> : undefined} />
      <div className="page">
        <Tabs tabs={[{ id: 'club', label: 'Club details' }, { id: 'rules', label: 'Booking rules' }, { id: 'arenas', label: 'Arenas' }, { id: 'horses', label: 'Skill Level' }, { id: 'waivers', label: 'Waivers' }, { id: 'audit', label: 'Activity log' }].filter((x) => (scope === 'setup' ? ['arenas', 'horses'] : ['club', ...(SHOW.bookingRules ? ['rules'] : []), ...(SHOW.waivers ? ['waivers'] : []), ...(SHOW.activityLog ? ['audit'] : [])]).includes(x.id)) as { id: typeof tab; label: string }[]} value={tab} onChange={setTab} />
        {tab === 'club' && <Load q={org}>{(o) => <ClubView club={o} site={branch ?? undefined} canEditClub={can('PATCH /organisation')} onEditClub={() => setF('club')} onLogo={saveLogo} />}</Load>}
        {tab === 'club' && <Card title="Booking calendar" actions={can('PATCH /branches/:/policy') ? <Btn small onClick={() => setF('ahead')}>Edit</Btn> : undefined}><Load q={policy}>{(d) => <p>{d.policy.bookUntil ? <>{tr('Riders can book up to')} <b>{fmtDate(dayStartIso(String(d.policy.bookUntil)))}</b>.</> : tr('No limit: riders can book any date ahead.')}</p>}</Load></Card>}
        {tab === 'rules' && <Load q={policy}>{(d) => <RulesView policy={d.policy as unknown as Record<string, unknown>} currency={currency} canEdit={can('PATCH /branches/:/policy')} onEdit={() => setF('rules')} />}</Load>}
        {tab === 'arenas' && <Card flex><Load q={arenas}>{(d) => <Table rowKey={(a) => a.id} rows={d.arenas} empty="No arenas yet. Add each arena with its hours, capacity and coach." cols={[{ head: 'Name', cell: (a) => <b>{a.name}</b> }, { head: 'Skill Level', cell: (a) => a.supportedLevels.map(label).join(', '), width: '1.4fr' }, { head: 'Capacity', cell: (a) => a.maxCapacity, width: '0.6fr' }, { head: 'Coach', cell: (a) => (a.coaches.length ? a.coaches.map((x) => x.name).join(', ') : 'Any coach') }, { head: 'Arena Type', cell: (a) => label(a.kind), width: '0.7fr' }, { head: 'Arena Timings', cell: (a) => (a.hours.length ? a.hours.map((x) => `${x.from}–${x.to}`).join(', ') : 'All hours'), width: '1.2fr' }, { head: 'Surface', cell: (a) => a.surface ?? '', width: '0.7fr' }, { head: 'Status', cell: (a) => <Badge value={a.active ? 'active' : 'inactive'} />, width: '0.7fr' }, { head: '', right: true, width: '1.6fr', cell: (a) => <span className="actions">{can('PATCH /arenas/:') && <Btn small onClick={() => setF({ edit: a })}>Edit</Btn>}{can('POST /arenas/:/slot-schedule') && <Btn small onClick={() => setF({ slots: a })}>Timings</Btn>}<More items={[{ label: 'Closures', onClick: () => setF({ closures: a }) }, can('DELETE /arenas/:') && { label: 'Delete', danger: true, onClick: () => setF({ remove: a }) }]} /></span> }]} />}</Load></Card>}
        {tab === 'horses' && <><SkillLevels /><HorseLevels /></>}
        {tab === 'waivers' && <Waivers />}
        {tab === 'audit' && <Card flex title="Who did what"><Load q={audit}>{(d) => <><Table rowKey={(e) => e.id} rows={d.entries} empty="Nothing recorded." cols={[{ head: 'When', cell: (e) => fmtDateTime(e.at) }, { head: 'Who', cell: (e) => e.actorName ?? 'System' }, { head: 'Action', cell: (e) => label(e.action.replace(/\./g, '_')) }, { head: 'On', cell: (e) => (e.entityName ? `${label(e.entity)} · ${e.entityName}` : label(e.entity)) }, { head: 'From', cell: (e) => label(e.source), width: '0.8fr' }, { head: 'Details', cell: (e) => auditDetail(e.detail), width: '3fr' }]} /><nav className="pager"><span className="sub">{d.entries.length} {tr('shown')}</span><span className="pager-pages"><Btn small disabled={olderThan.length === 0} onClick={() => setOlderThan(olderThan.slice(0, -1))}>‹ {tr('Newer')}</Btn><Btn small disabled={d.nextBefore === null} onClick={() => setOlderThan([...olderThan, d.nextBefore!])}>{tr('Older')} ›</Btn></span></nav></>}</Load></Card>}
      </div>

      {f === 'club' && org.data && <FormDialog done="Club details updated" title="Your club" onClose={() => setF(null)} onDone={() => { setF(null); org.reload(); }}
        initial={{ name: /^\[/.test(org.data.name) ? '' : org.data.name, taxNumber: org.data.taxNumber ?? '', address: org.data.address ?? '', phone: org.data.phone ?? '', email: org.data.email ?? '' }}
        fields={[
          { name: 'name', label: 'Club name', type: 'text', required: true, hint: 'As it should appear on receipts, invoices and emails.' },
          { name: 'taxNumber', label: 'Tax registration number (TRN)', type: 'text', hint: 'Printed on receipts and invoices.' },
          { name: 'address', label: 'Address', type: 'textarea' },
          { name: 'phone', label: 'Phone', type: 'tel' },
          { name: 'email', label: 'Email', type: 'email' },
        ]}
        onSubmit={(v) => api('PATCH', '/organisation', { name: v.name, taxNumber: v.taxNumber || null, address: v.address || null, phone: v.phone || null, email: v.email || null })} />}
      {f === 'branch' && branch && <FormDialog title="Edit branch" onClose={() => setF(null)} onDone={() => { toastAfterReload(tr('Branch updated')); window.location.reload(); }} initial={{ name: branch.name, timeZone: branch.timeZone, address: branch.address ?? '', location: branch.location ?? '', opensAt: branch.opensAt ?? '', closesAt: branch.closesAt ?? '', holidays: (branch.holidays ?? []).join(', ') }}
        fields={[{ name: 'name', label: 'Name', type: 'text', required: true }, { name: 'address', label: 'Address', type: 'textarea' }, { name: 'location', label: 'Location', type: 'text', hint: 'An area, a landmark or a map link.' }, { name: 'timeZone', label: 'Time zone', type: 'text', required: true, hint: 'For example Asia/Dubai. All class times use this zone.' },
          { name: 'opensAt', label: 'Opens at', type: 'text', hint: '24-hour time such as 06:00. Leave both empty for no limit.' }, { name: 'closesAt', label: 'Closes at', type: 'text', hint: 'For example 22:00.' }, { name: 'holidays', label: 'Holidays', type: 'textarea', hint: 'Dates such as 2026-12-01, separated by commas.' }]}
        onSubmit={(v) => api('PATCH', `/branches/${branchId}`, { name: v.name, timeZone: v.timeZone, address: v.address || null, location: v.location || null, opensAt: v.opensAt || null, closesAt: v.closesAt || null, holidays: String(v.holidays || '').split(/[\s,]+/).filter(Boolean) })} />}
      {f === 'newBranch' && <FormDialog title="New branch" onClose={() => setF(null)} onDone={() => { toastAfterReload(tr('Branch added')); window.location.reload(); }} initial={{ timeZone: branch?.timeZone ?? 'Asia/Dubai', currency: branch?.currency ?? 'AED' }}
        fields={[{ name: 'name', label: 'Name', type: 'text', required: true }, { name: 'timeZone', label: 'Time zone', type: 'text', required: true }, { name: 'currency', label: 'Currency', type: 'text', required: true }, { name: 'address', label: 'Address', type: 'textarea' }]}
        onSubmit={(v) => post('/branches', { name: v.name, timeZone: v.timeZone, currency: v.currency, ...(v.address ? { address: v.address } : {}) })} />}
      {f === 'ahead' && <FormDialog done="Booking calendar updated" title="Booking calendar" onClose={() => setF(null)} onDone={done} initial={{ bookUntil: String(policy.data?.policy.bookUntil ?? '') }}
        fields={[{ name: 'bookUntil', label: 'Riders can book up to', type: 'date', hint: 'Choose any date. Leave it empty for no limit.' }]}
        onSubmit={(v) => api('PATCH', `/branches/${branchId}/policy`, { bookUntil: v.bookUntil ? String(v.bookUntil) : null })} />}
      {f === 'rules' && <FormDialog done="Booking rules updated" title="Booking rules" onClose={() => setF(null)} onDone={done} initial={ruleInitial(policy.data?.policy ?? {})} fields={ruleFields()} onSubmit={(v) => api('PATCH', `/branches/${branchId}/policy`, ruleBody(v))} />}
      {f === 'newArena' && <FormDialog done="Arena added" title="New arena" onClose={() => setF(null)} onDone={done} initial={{ supportedLevels: [...LEVELS], coachIds: [], active: true }} fields={newArenaFields} onSubmit={(v) => post('/arenas', { branchId, name: v.name, maxCapacity: Number(v.maxCapacity), supportedLevels: v.supportedLevels, ...given({ ...arenaBody(v), hours: (v.hours as Slot[]).filter((x) => x.from && x.to) }), active: v.active === true, coachIds: v.coachIds })} />}
      {typeof f === 'object' && f && 'edit' in f && <FormDialog done="Arena updated" title={`Edit ${f.edit.name}`} onClose={() => setF(null)} onDone={done} initial={{ ...asValues(f.edit, ['kind', 'surface']), active: f.edit.active, name: f.edit.name, maxCapacity: String(f.edit.maxCapacity), supportedLevels: f.edit.supportedLevels, coachIds: f.edit.coaches.map((x) => x.id) }} fields={arenaFields} onSubmit={(v) => api('PATCH', `/arenas/${f.edit.id}`, { name: v.name, maxCapacity: Number(v.maxCapacity), supportedLevels: v.supportedLevels, ...arenaBody(v), coachIds: v.coachIds })} />}
      {typeof f === 'object' && f && 'slots' in f && <ArenaSlots arena={f.slots} onClose={() => setF(null)} onDone={done} />}
      {typeof f === 'object' && f && 'remove' in f && <Confirm done="Arena deleted" title={`Delete ${f.remove.name}?`} text="It disappears from the lists and no horse or session can use it. Past sessions keep its name. This cannot be undone." danger onClose={() => setF(null)} onDone={done} action={() => api('DELETE', `/arenas/${f.remove.id}`)} />}
      {typeof f === 'object' && f && 'closures' in f && <ClosuresDialog arena={f.closures} onClose={() => setF(null)} />}
    </>
  );
}

function ClosuresDialog({ arena, onClose }: { arena: Arena; onClose: () => void }) {
  const { can } = useAuth();
  const q = useQuery<{ closures: Closure[] }>(`/arenas/${arena.id}/closures`);
  const [adding, setAdding] = useState(false);
  const [drop, setDrop] = useState<Closure | null>(null);
  return (
    <Modal title={`Closures: ${arena.name}`} onClose={onClose} wide>
      {can('POST /arenas/:/closures') && <div className="actions" style={{ paddingBottom: 8 }}><Btn small kind="primary" onClick={() => setAdding(true)}>Add closure</Btn></div>}
      <Load q={q}>{(d) => <Table rowKey={(c) => c.id} rows={d.closures} empty="No closures." cols={[{ head: 'From', cell: (c) => fmtDateTime(c.from) }, { head: 'To', cell: (c) => fmtDateTime(c.to) }, { head: 'Reason', cell: (c) => c.reason }, { head: '', right: true, width: '0.8fr', cell: (c) => (can('DELETE /arenas/:/closures/:') ? <Btn small kind="danger" onClick={() => setDrop(c)}>Remove</Btn> : null) }]} />}</Load>
      {adding && <FormDialog done="Arena closure added" title="Close this arena" onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); }} fields={[{ name: 'from', label: 'From', type: 'datetime', required: true }, { name: 'to', label: 'To', type: 'datetime', required: true }, { name: 'reason', label: 'Reason', type: 'text', required: true, hint: 'Refused if rides are planned in this time. Move or cancel those first, from the calendar.' }]} onSubmit={(v) => post(`/arenas/${arena.id}/closures`, { from: zonedToIso(String(v.from)), to: zonedToIso(String(v.to)), reason: v.reason })} />}
      {drop && <Confirm done="Closure removed" title="Remove this closure?" text={drop.reason} danger onClose={() => setDrop(null)} onDone={() => { setDrop(null); q.reload(); }} action={() => api('DELETE', `/arenas/${arena.id}/closures/${drop.id}`)} />}
    </Modal>
  );
}

const arenaBody = (v: Values) => ({
  kind: textOrNull(v.kind), surface: textOrNull(v.surface), active: v.active === true,
});

interface Waiver { id: string; version: string; body: string; requiresResign: boolean; publishedAt: string }
/** The waiver wording over time. A rider's record shows the version they accepted. */
function Waivers() {
  const { can } = useAuth();
  const { branchId } = useBranch();
  const q = useQuery<{ versions: Waiver[] }>(branchId ? `/waiver-versions${qs({ branchId })}` : null);
  const [adding, setAdding] = useState(false);
  const [read, setRead] = useState<Waiver | null>(null);
  return (
    <Card title="Waiver versions" actions={can('POST /waiver-versions') ? <Btn kind="primary" onClick={() => setAdding(true)}>Publish new version</Btn> : undefined}>
      <Load q={q}>{(d) => <Table rowKey={(w) => w.id} rows={d.versions} empty="No version published. Any signed waiver is accepted." onRow={setRead} cols={[
        { head: 'Version', cell: (w) => <b>{w.version}</b> }, { head: 'Published', cell: (w) => fmtDateTime(w.publishedAt) }, { head: 'Everyone signs again', cell: (w) => (w.requiresResign ? 'Yes' : 'No') },
      ]} />}</Load>
      {adding && <FormDialog done="Waiver version published" wide title="New waiver version" submit="Publish" onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); }} initial={{ requiresResign: true }}
        fields={[{ name: 'version', label: 'Version number', type: 'text', required: true }, { name: 'body', label: 'Wording', type: 'textarea', required: true }, { name: 'requiresResign', label: 'Riders must sign this version before riding again', type: 'checkbox' }]}
        onSubmit={(v) => post('/waiver-versions', { branchId, version: v.version, body: v.body, requiresResign: v.requiresResign === true })} />}
      {read && <Modal title={`Waiver ${read.version}`} onClose={() => setRead(null)} wide><p style={{ whiteSpace: 'pre-wrap' }}>{read.body}</p></Modal>}
    </Card>
  );
}
