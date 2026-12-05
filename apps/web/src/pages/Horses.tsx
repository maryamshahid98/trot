import { tr } from '../i18n';
import type { FieldDef } from '../ui/FormDialog';
import { useRef, useState } from 'react';
import { ReplaceHorse } from './ReplaceHorse';
import { api, get, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { HORSE_STATUSES, LEVELS, SHOW } from '../constants';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDateTime, label, todayLocal } from '../lib/format';
import { errorText, qs, useQuery } from '../lib/useApi';
import type { Horse } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Btn, Card, Load, Modal, PageHead, Table, Tabs, More, Pager, Avatar, useToast } from '../ui/kit';
import { opts, useRideTypes } from '../ui/pickers';
import { given, numberOrNull, textOrNull } from '../lib/form';
import type { Values } from '../ui/FormDialog';
import { HorseRecord } from './HorseRecord';
import { IncidentDialog, IncidentList, ReportIncident } from './Incidents';

/** A horse needs at least one level; a limit of its own only where it differs from its levels'. */
const OWN_FIELDS = [
  ['maxRiderWeightKg', 'Heaviest rider (kg)'], ['minRiderAge', 'Youngest rider (years)'],
  ['maxSessionsPerDay', 'Most sessions a day'], ['maxSessionsPerWeek', 'Most sessions a week'],
  ['minRestMinutes', 'Rest between sessions (minutes)'],
] as const;
const differs = (v: Values) => v.different === true;
const horseFields = (rideTypes: { value: string; label: string }[]): FieldDef[] => [
  { name: 'name', label: 'Name', type: 'text', required: true },
  { name: 'levels', label: 'Skill Level', type: 'checks', required: true, options: opts(LEVELS), hint: 'Tick every level this horse works at. It is used in arenas of those levels. Its riders and limits come from these levels (Arena Setup, Skill Level); where they differ, the strictest limit applies.' },
  { name: 'rideTypeIds', label: 'Ride Types', type: 'checks', options: rideTypes, showIf: () => rideTypes.length > 0, hint: 'Tick the rides this horse is approved for, for example the beach or the desert. Leave all empty if it can do any ride.' },
  { name: 'owner', label: 'Owner', type: 'text' },
  { name: 'different', label: 'Different limit for this horse', type: 'checkbox' },
  ...OWN_FIELDS.map(([name, text]): FieldDef => ({ name, label: text, type: 'number', min: name === 'minRiderAge' || name === 'minRestMinutes' ? 0 : 1, showIf: differs, hint: 'Empty uses the limit of its levels.' })),
];
const horseBody = (v: Values) => ({
  name: v.name, levels: v.levels, rideTypeIds: v.rideTypeIds, owner: textOrNull(v.owner),
  ...Object.fromEntries(OWN_FIELDS.map(([key]) => [key, differs(v) ? numberOrNull(v[key]) : null])),
});
const horseInitial = (h: Horse): Values => ({
  name: h.name, levels: h.levels, rideTypeIds: h.rideTypes.map((t) => t.id), owner: h.owner ?? '', different: Object.keys(h.ownLimits ?? {}).length > 0,
  ...Object.fromEntries(OWN_FIELDS.map(([key]) => [key, h.ownLimits?.[key] === undefined ? '' : String(h.ownLimits[key])])),
});


const PAGE = 25;

export function Horses() {
  const { can } = useAuth();
  const { branchId, branch } = useBranch();
  const [filter, setFilter] = useState<'all' | 'available' | 'resting' | 'unavailable' | 'incidents'>('all');
  const tab = filter === 'incidents' ? 'incidents' : 'horses';
  const statusOf = { all: '', available: 'available', resting: 'resting', unavailable: 'reserved,under_training,medical_hold,injured,retired,deceased', incidents: '' }[filter];
  const [form, setForm] = useState<null | 'new' | { edit: Horse } | { status: Horse } | { load: Horse } | { record: Horse } | 'incident' | { incidentId: string } | { replace: Horse }>(null);
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const horses = useQuery<{ total: number; horses: Horse[]; counts: Record<string, number>; workingToday: number }>(branchId && tab === 'horses' ? `/horses${qs({ branchId, q: q.trim(), status: statusOf, limit: PAGE, offset })}` : null);
  const [iOffset, setIOffset] = useState(0);
  const incidents = useQuery<{ total: number; incidents: Parameters<typeof IncidentList>[0]['rows'] }>(branchId && tab === 'incidents' ? `/incidents${qs({ branchId, limit: PAGE, offset: iOffset })}` : null);
  const rideTypes = useRideTypes();
  const fields = horseFields(rideTypes.options);
  const reload = () => { horses.reload(); incidents.reload(); setForm(null); };
  const toast = useToast();
  const becameUnfit = useRef(''); // set by the status form: the status the horse can no longer work in (empty when it is fit)
  /** The Replace screen opens only for a horse that is on a ride still to come. */
  const offerReplacement = async (h: Horse, status: string) => {
    try {
      const { upcoming } = await get<{ upcoming: unknown[] }>(`/horses/${h.id}/upcoming`);
      if (upcoming.length) setForm({ replace: { ...h, status } });
    } catch (e) { toast(errorText(e), true); }
  };
  const counts = horses.data?.counts ?? {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);


  return (
    <>
      <PageHead title="Horses DB" sub={`${branch?.name ?? ''} · ${total} ${tr('horses')} · ${horses.data?.workingToday ?? 0} ${tr('working today')}`} actions={<>
        <Tabs tabs={[{ id: 'all', label: 'All', count: total }, { id: 'available', label: 'Available', count: counts.available ?? 0 }, { id: 'resting', label: 'Resting', count: counts.resting ?? 0 }, { id: 'unavailable', label: 'Not available', count: total - (counts.available ?? 0) - (counts.resting ?? 0) }, ...(SHOW.incidents ? [{ id: 'incidents' as const, label: 'Incidents' }] : [])]} value={filter} onChange={(f) => { setFilter(f); setOffset(0); setIOffset(0); }} />
        {tab === 'horses' && can('POST /horses') ? <Btn kind="primary" onClick={() => setForm('new')}>New horse</Btn> : tab === 'incidents' && can('POST /incidents') ? <Btn kind="primary" onClick={() => setForm('incident')}>Report incident</Btn> : null}
      </>} />
      <div className="page">
        {tab === 'horses' && (
          <Card flex>
            <div className="filters"><input aria-label="Search horses" placeholder="Search by name" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} /></div>
            <Load q={horses}>{(d) => <><Table rowKey={(h) => h.id} rows={d.horses} onRow={can('PATCH /horses/:') ? (h) => setForm({ edit: h }) : undefined} empty="No horses here. Add your horses first; arenas and rides come after." cols={[
              { head: 'Horse', width: '1.5fr', cell: (h) => <span className="who"><Avatar name={h.name} /><span><b>{h.name}</b>{h.stable || h.stall ? <><br /><span className="sub">{[h.stable, h.stall].filter(Boolean).join(' · ')}</span></> : null}</span></span> },
              { head: 'Owner', cell: (h) => h.owner ?? '' },
              ...(SHOW.horseWorkload ? [{ head: 'Today', cell: (h: Horse) => ((h.todaySessions ?? 0) > 0 || h.maxSessionsPerDay ? `${h.todaySessions ?? 0}${h.maxSessionsPerDay ? ` / ${h.maxSessionsPerDay}` : ''} ${tr('sessions')}` : '') }] : []),
              { head: 'Skill Level', width: '1.2fr', cell: (h) => h.levels.map(label).join(', ') },
              { head: 'Ride Types', width: '1.2fr', cell: (h) => (h.rideTypes.length ? h.rideTypes.map((t) => t.name).join(', ') : tr('Any ride')) },
              { head: 'Status', cell: (h) => <span><Badge value={h.status} />{SHOW.horseCare && h.nextCareDue ? <><br /><span className="sub">{tr('Care due')} {h.nextCareDue}</span></> : null}</span> },
              { head: '', right: true, cell: (h) => (
                <More dots items={[can('PATCH /horses/:') && { label: 'Edit', onClick: () => setForm({ edit: h }) }, SHOW.horseCare && { label: 'Record', onClick: () => setForm({ record: h }) }, SHOW.horseWorkload && { label: 'Workload', onClick: () => setForm({ load: h }) }, can('POST /horses/:/status') && { label: 'Status', onClick: () => setForm({ status: h }) }, can('POST /schedule/:/horses/:/replace') && h.status !== 'available' && !!h.upcomingRides && { label: 'Replace this horse', onClick: () => setForm({ replace: h }) }]} />
              ) },
            ]} /><Pager offset={offset} page={PAGE} total={d.total} onChange={setOffset} /></>}</Load>
          </Card>
        )}
        {tab === 'incidents' && (
          <Card flex><Load q={incidents}>{(d) => <><IncidentList rows={d.incidents} onOpen={(i) => setForm({ incidentId: i.id })} /><Pager offset={iOffset} page={PAGE} total={d.total} onChange={setIOffset} /></>}</Load></Card>
        )}
      </div>

      {form === 'new' && <FormDialog done="Horse added" title="New horse" onClose={() => setForm(null)} onDone={reload} initial={{ levels: [LEVELS[0]] }} fields={fields} onSubmit={(v) => post('/horses', { branchId, ...given(horseBody(v)) })} />}
      {typeof form === 'object' && form && 'record' in form && <HorseRecord horse={form.record} canAdd={can('POST /horses/:/care')} onClose={() => { setForm(null); horses.reload(); }} />}
      {typeof form === 'object' && form && 'edit' in form && <FormDialog done="Horse updated" title={`Edit ${form.edit.name}`} onClose={() => setForm(null)} onDone={reload} initial={horseInitial(form.edit)} fields={fields} onSubmit={(v) => api('PATCH', `/horses/${form.edit.id}`, horseBody(v))} />}
      {typeof form === 'object' && form && 'status' in form && <FormDialog done="Horse status updated" title={`Status: ${form.status.name}`} onClose={() => setForm(null)} onDone={() => { const h = form.status; const unfit = becameUnfit.current; reload(); if (unfit && can('POST /schedule/:/horses/:/replace')) void offerReplacement(h, unfit); }} initial={{ status: form.status.status }} fields={[{ name: 'status', label: 'Status', type: 'select', required: true, options: opts(HORSE_STATUSES) }, { name: 'reason', label: 'Reason', type: 'text', hint: 'Needed for medical hold, injury, retirement and death. Only a manager can retire a horse or record that it has died.' }]} onSubmit={async (v) => { const r = await post<{ affectedClasses: unknown[] }>(`/horses/${form.status.id}/status`, { status: v.status, ...(v.reason ? { reason: v.reason } : {}) }); becameUnfit.current = v.status === 'available' ? '' : String(v.status); return r; }} />}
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
          { head: 'When', cell: (x) => fmtDateTime(x.startsAt) }, { head: 'Ride', cell: (x) => <b>{x.title}</b> }, { head: 'Rider', cell: (x) => x.riderName ?? 'Everyone' },
          { head: 'Minutes', cell: (x) => Math.round((x.endsAt - x.startsAt) / 60_000) },
        ]} />
      </>)}</Load>
    </Modal>
  );
}
