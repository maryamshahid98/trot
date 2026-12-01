import type { FieldDef } from '../ui/FormDialog';
import { useRef, useState } from 'react';
import { ReplaceHorse } from './ReplaceHorse';
import { api, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { HORSE_STATUSES, LEVELS } from '../constants';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDateTime, label, todayLocal } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import type { Horse } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Btn, Card, Load, Modal, PageHead, Table, Tabs } from '../ui/kit';
import { opts, useArenas } from '../ui/pickers';
import { given, numberOrNull, textOrNull } from '../lib/form';
import type { Values } from '../ui/FormDialog';
import { HorseRecord } from './HorseRecord';
import { IncidentDialog, IncidentList, ReportIncident } from './Incidents';

/** A horse needs its level; a limit of its own only where it differs from the level's. */
const OWN_FIELDS = [
  ['maxRiderWeightKg', 'Heaviest rider (kg)'], ['minRiderAge', 'Youngest rider (years)'],
  ['maxSessionsPerDay', 'Most sessions a day'], ['maxSessionsPerWeek', 'Most sessions a week'],
] as const;
const differs = (v: Values) => v.different === true;
const HORSE_FIELDS: FieldDef[] = [
  { name: 'name', label: 'Name', type: 'text', required: true },
  { name: 'level', label: 'Level', type: 'select', required: true, options: opts(LEVELS), hint: 'Its riders and limits come from this level (Administration, Horse levels).' },
  { name: 'owner', label: 'Owner', type: 'text' }, { name: 'stable', label: 'Stable', type: 'text' },
  { name: 'different', label: 'Different limit for this horse', type: 'checkbox' },
  ...OWN_FIELDS.map(([name, text]): FieldDef => ({ name, label: text, type: 'number', min: name === 'minRiderAge' ? 0 : 1, showIf: differs, hint: 'Empty uses the level’s limit.' })),
];
const horseBody = (v: Values) => ({
  name: v.name, level: v.level, owner: textOrNull(v.owner), stable: textOrNull(v.stable),
  ...Object.fromEntries(OWN_FIELDS.map(([key]) => [key, differs(v) ? numberOrNull(v[key]) : null])),
});
const horseInitial = (h: Horse): Values => ({
  name: h.name, level: h.level ?? '', owner: h.owner ?? '', stable: h.stable ?? '', different: Object.keys(h.ownLimits ?? {}).length > 0,
  ...Object.fromEntries(OWN_FIELDS.map(([key]) => [key, h.ownLimits?.[key] === undefined ? '' : String(h.ownLimits[key])])),
});


export function Horses() {
  const { can } = useAuth();
  const { branchId, branch } = useBranch();
  const arenas = useArenas();
  const [tab, setTab] = useState<'horses' | 'incidents'>('horses');
  const [form, setForm] = useState<null | 'new' | { edit: Horse } | { status: Horse } | { load: Horse } | { record: Horse } | 'incident' | { incidentId: string } | { replace: Horse }>(null);
  const [q, setQ] = useState('');
  const horses = useQuery<{ horses: Horse[] }>(branchId && tab === 'horses' ? `/horses${qs({ branchId, q: q.trim() })}` : null);
  const incidents = useQuery<{ total: number; incidents: Parameters<typeof IncidentList>[0]['rows'] }>(branchId && tab === 'incidents' ? `/incidents${qs({ branchId })}` : null);
  const reload = () => { horses.reload(); incidents.reload(); setForm(null); };
  const becameUnfit = useRef(false); // set by the status form: the horse can no longer work
  const arenaName = (id: string) => arenas.options.find((o) => o.value === id)?.label ?? '';


  return (
    <>
      <PageHead title="Horses" sub={branch?.name} actions={tab === 'horses' && can('POST /horses') ? <Btn kind="primary" onClick={() => setForm('new')}>New horse</Btn> : can('POST /incidents') ? <Btn kind="primary" onClick={() => setForm('incident')}>Report incident</Btn> : undefined} />
      <div className="page">
        <Tabs tabs={[{ id: 'horses', label: 'Horses' }, { id: 'incidents', label: 'Incidents' }]} value={tab} onChange={setTab} />
        {tab === 'horses' && (
          <Card flex>
            <div className="filters"><input aria-label="Search horses" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <Load q={horses}>{(d) => <Table rowKey={(h) => h.id} rows={d.horses} empty="No horses yet." cols={[
              { head: 'Horse', cell: (h) => <span><b>{h.name}</b>{h.stable || h.stall ? <><br /><span className="sub">{[h.stable, h.stall].filter(Boolean).join(' · ')}</span></> : null}</span> }, { head: 'Status', cell: (h) => <Badge value={h.status} /> },
              { head: 'Limits', cell: (h) => [h.maxRiderWeightKg ? `≤ ${h.maxRiderWeightKg} kg` : null, h.minRiderAge ? `${h.minRiderAge}+ years` : null, h.nextCareDue ? `care due ${h.nextCareDue}` : null].filter(Boolean).join(', ') },
              { head: 'Level', cell: (h) => (h.level ? label(h.level) : '') }, { head: 'May carry', cell: (h) => h.suitableLevels.map(label).join(', '), width: '1.4fr' }, { head: 'Arenas', cell: (h) => h.arenaIds.map(arenaName).join(', '), width: '1.4fr' },
              { head: '', width: '2.2fr', right: true, cell: (h) => (
                <span className="actions"><Btn small onClick={() => setForm({ record: h })}>Record</Btn><Btn small onClick={() => setForm({ load: h })}>Workload</Btn>{can('POST /horses/:/status') && <Btn small onClick={() => setForm({ status: h })}>Status</Btn>}{can('POST /schedule/:/horses/:/replace') && h.status !== 'available' && <Btn small kind="primary" onClick={() => setForm({ replace: h })}>Replace</Btn>}{can('PATCH /horses/:') && <Btn small onClick={() => setForm({ edit: h })}>Edit</Btn>}</span>
              ) },
            ]} />}</Load>
          </Card>
        )}
        {tab === 'incidents' && (
          <Card flex><Load q={incidents}>{(d) => <IncidentList rows={d.incidents} onOpen={(i) => setForm({ incidentId: i.id })} />}</Load></Card>
        )}
      </div>

      {form === 'new' && <FormDialog title="New horse" onClose={() => setForm(null)} onDone={reload} initial={{ level: LEVELS[0] }} fields={HORSE_FIELDS} onSubmit={(v) => post('/horses', { branchId, arenaIds: [], ...given(horseBody(v)) })} />}
      {typeof form === 'object' && form && 'record' in form && <HorseRecord horse={form.record} canAdd={can('POST /horses/:/care')} onClose={() => { setForm(null); horses.reload(); }} />}
      {typeof form === 'object' && form && 'edit' in form && <FormDialog title={`Edit ${form.edit.name}`} onClose={() => setForm(null)} onDone={reload} initial={horseInitial(form.edit)} fields={HORSE_FIELDS} onSubmit={(v) => api('PATCH', `/horses/${form.edit.id}`, horseBody(v))} />}
      {typeof form === 'object' && form && 'status' in form && <FormDialog title={`Status: ${form.status.name}`} onClose={() => setForm(null)} onDone={() => { const h = form.status; horses.reload(); if (becameUnfit.current && can('POST /schedule/:/horses/:/replace')) setForm({ replace: h }); else reload(); }} initial={{ status: form.status.status }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: opts(HORSE_STATUSES) }, { name: 'reason', label: 'Reason', type: 'text', hint: 'Needed for medical hold, injury and retirement.' }]} onSubmit={async (v) => { const r = await post<{ affectedClasses: unknown[] }>(`/horses/${form.status.id}/status`, { status: v.status, ...(v.reason ? { reason: v.reason } : {}) }); becameUnfit.current = v.status !== 'available'; return r; }} />}
      {typeof form === 'object' && form && 'replace' in form && <ReplaceHorse horse={form.replace} onClose={reload} />}
      {form === 'incident' && <ReportIncident onClose={() => setForm(null)} onDone={reload} />}
      {typeof form === 'object' && form && 'incidentId' in form && <IncidentDialog id={form.incidentId} onClose={reload} />}
      {typeof form === 'object' && form && 'load' in form && <WorkloadDialog horse={form.load} onClose={() => setForm(null)} />}
    </>
  );
}

interface Session { assignmentId: string; title: string; startsAt: number; endsAt: number; riderName: string | null }
function WorkloadDialog({ horse, onClose }: { horse: Horse; onClose: () => void }) {
  const day = todayLocal();
  const q = useQuery<{ total: number; sessions: Session[] }>(`/horses/${horse.id}/workload${qs({ from: dayStartIso(addDays(day, -30)), to: dayEndIso(addDays(day, 30)) })}`);
  return (
    <Modal title={`Workload: ${horse.name}`} onClose={onClose} wide>
      <Load q={q}>{(w) => (<>
        <p className="sub">{w.total} sessions from 30 days ago to 30 days ahead. {Math.round(w.sessions.reduce((n, x) => n + (x.endsAt - x.startsAt), 0) / 360_000) / 10} hours.</p>
        <Table rowKey={(x) => x.assignmentId} rows={w.sessions} empty="No sessions." cols={[
          { head: 'When', cell: (x) => fmtDateTime(x.startsAt) }, { head: 'Class or ride', cell: (x) => <b>{x.title}</b> }, { head: 'Rider', cell: (x) => x.riderName ?? 'Everyone' },
          { head: 'Minutes', cell: (x) => Math.round((x.endsAt - x.startsAt) / 60_000) },
        ]} />
      </>)}</Load>
    </Modal>
  );
}
