import { useState } from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useBranch } from '../lib/branch';
import { label } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import { Btn, Card, Load, Table } from '../ui/kit';

const MOST = 10;
interface Named { level: string; name: string | null }
const usual = (level: string) => level.charAt(0).toUpperCase() + level.slice(1);

/** Skill level: the club's names for the levels, from easiest to hardest, and adding more. */
export function SkillLevels() {
  const { can } = useAuth();
  const { branchId } = useBranch();
  const q = useQuery<{ levels: Named[] }>(branchId ? `/skill-levels${qs({ branchId })}` : null);
  const [edit, setEdit] = useState(false);
  const [add, setAdd] = useState(false);
  const levels = q.data?.levels ?? [];
  const canSave = can('PUT /skill-levels');
  return (
    <Card title="Skill Level" actions={canSave && q.data ? <span className="actions"><Btn small onClick={() => setEdit(true)}>Rename</Btn>{levels.length < MOST && <Btn small kind="primary" onClick={() => setAdd(true)}>Add level</Btn>}</span> : undefined}>
      <Load q={q}>{(d) => <Table rowKey={(l) => l.level} rows={d.levels} empty="No levels." cols={[
        { head: 'Skill Level ID', cell: (l) => levels.indexOf(l) + 1, width: '0.5fr' },
        { head: 'Name', cell: (l) => <b>{l.name ?? label(l.level)}</b> },
      ]} />}</Load>
      {edit && q.data && (
        <FormDialog title="Skill Level names" onClose={() => setEdit(false)} onDone={() => window.location.reload()}
          initial={Object.fromEntries(q.data.levels.map((l) => [l.level, l.name ?? '']))}
          fields={q.data.levels.map((l, i) => ({ name: l.level, label: i < 3 ? `Level ${i + 1} (${usual(l.level)})` : `Level ${i + 1}`, type: 'text' as const, required: i >= 3, hint: i < 3 ? 'Empty keeps the usual name.' : undefined }))}
          onSubmit={(v) => api('PUT', '/skill-levels', { branchId, names: Object.fromEntries(levels.map((l) => [l.level, String(v[l.level] ?? '')])) })} />
      )}
      {add && (
        <FormDialog title="Add skill level" submit="Add" onClose={() => setAdd(false)} onDone={() => window.location.reload()} initial={{ name: '' }}
          fields={[{ name: 'name', label: 'Name', type: 'text', required: true, hint: 'It comes after the last level, as a harder one. It cannot be deleted. Then tick it on the arenas and horses that take it.' }]}
          onSubmit={(v) => api('PUT', '/skill-levels', { branchId, names: { [`level_${levels.length + 1}`]: String(v.name) } })} />
      )}
    </Card>
  );
}
