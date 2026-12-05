import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { LEVELS } from '../constants';
import { useBranch } from '../lib/branch';
import { label } from '../lib/format';
import { numberOrNull } from '../lib/form';
import { qs, useQuery } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Card, Load, Table } from '../ui/kit';
import { opts } from '../ui/pickers';

export interface HorseLevel { level: string; riderLevels: string[]; maxRiderWeightKg: number | null; minRiderAge: number | null; maxSessionsPerDay: number | null; maxSessionsPerWeek: number | null; minRestMinutes: number | null }

const LIMITS = [
  ['maxRiderWeightKg', 'Heaviest rider (kg)'], ['minRiderAge', 'Youngest rider (years)'],
  ['maxSessionsPerDay', 'Most sessions a day'], ['maxSessionsPerWeek', 'Most sessions a week'],
  ['minRestMinutes', 'Rest between sessions (minutes)'],
] as const;

/** Left empty, these fall back to the club's own rule rather than to no limit. */
const clubRule = (key: string) => key.startsWith('maxSessions') || key === 'minRestMinutes';

/** The limits set once for each level of horse. */
export function HorseLevels() {
  const { can } = useAuth();
  const { branchId } = useBranch();
  const q = useQuery<{ levels: HorseLevel[] }>(branchId ? `/horse-levels${qs({ branchId })}` : null);
  const [edit, setEdit] = useState<HorseLevel | null>(null);
  return (
    <Card flex title="Limits for each level of horse">
      <p className="sub" style={{ marginTop: 0 }}>Set these once. Every horse of a level takes its limits, unless the horse has a different limit of its own. A horse with several levels takes the strictest limit of them.</p>
      <Load q={q}>{(d) => <Table rowKey={(l) => l.level} rows={d.levels} empty="No levels." cols={[
        { head: 'Horse level', cell: (l) => <b>{label(l.level)}</b> }, { head: 'May carry', cell: (l) => l.riderLevels.map(label).join(', '), width: '1.6fr' },
        ...LIMITS.map(([key, head]) => ({ head, cell: (l: HorseLevel) => l[key] ?? (clubRule(key) ? 'Club rule' : 'No limit') })),
        { head: '', right: true, width: '0.7fr', cell: (l) => (can('PUT /horse-levels/:') ? <Btn small onClick={() => setEdit(l)}>Edit</Btn> : null) },
      ]} />}</Load>
      {edit && (
        <FormDialog done="Horse level limits updated" title={`${label(edit.level)} horses`} onClose={() => setEdit(null)} onDone={() => { setEdit(null); q.reload(); }}
          initial={{ riderLevels: edit.riderLevels, ...Object.fromEntries(LIMITS.map(([key]) => [key, edit[key] === null ? '' : String(edit[key])])) }}
          fields={[
            { name: 'riderLevels', label: 'Riders these horses may carry', type: 'checks', options: opts(LEVELS) },
            ...LIMITS.map(([name, text]) => ({ name, label: text, type: 'number' as const, min: name === 'minRiderAge' || name === 'minRestMinutes' ? 0 : 1, hint: name === 'minRestMinutes' ? 'Empty uses the club rule. 0 means no rest.' : clubRule(name) ? 'Empty uses the club rule.' : 'Empty means no limit.' })),
          ]}
          onSubmit={(v) => api('PUT', `/horse-levels/${edit.level}`, { branchId, riderLevels: v.riderLevels, ...Object.fromEntries(LIMITS.map(([key]) => [key, numberOrNull(v[key])])) })} />
      )}
    </Card>
  );
}
