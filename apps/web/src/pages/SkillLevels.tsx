import { tr } from '../i18n';
import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { LEVELS } from '../constants';
import { useBranch } from '../lib/branch';
import { label } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Card, Load, Table, toastAfterReload } from '../ui/kit';

interface Named { level: string; name: string | null }
const usual = (level: string) => level.charAt(0).toUpperCase() + level.slice(1);

/** Skill level: the club's own names for the three levels. */
export function SkillLevels() {
  const { can } = useAuth();
  const { branchId } = useBranch();
  const q = useQuery<{ levels: Named[] }>(branchId ? `/skill-levels${qs({ branchId })}` : null);
  const [edit, setEdit] = useState(false);
  return (
    <Card title="Skill Level" actions={can('PUT /skill-levels') ? <Btn small onClick={() => setEdit(true)}>Rename</Btn> : undefined}>
      <Load q={q}>{(d) => <Table rowKey={(l) => l.level} rows={d.levels} empty="No levels." cols={[
        { head: 'Skill Level ID', cell: (l) => LEVELS.indexOf(l.level as (typeof LEVELS)[number]) + 1, width: '0.5fr' },
        { head: 'Name', cell: (l) => <b>{l.name ?? label(l.level)}</b> },
      ]} />}</Load>
      {edit && q.data && (
        <FormDialog title="Skill Level names" onClose={() => setEdit(false)} onDone={() => { toastAfterReload(tr('Skill level names updated')); window.location.reload(); }}
          initial={Object.fromEntries(q.data.levels.map((l) => [l.level, l.name ?? '']))}
          fields={LEVELS.map((l) => ({ name: l, label: `Level ${LEVELS.indexOf(l) + 1} (${usual(l)})`, type: 'text' as const, hint: 'Empty keeps the usual name.' }))}
          onSubmit={(v) => api('PUT', '/skill-levels', { branchId, names: Object.fromEntries(LEVELS.map((l) => [l, String(v[l] ?? '')])) })} />
      )}
    </Card>
  );
}
