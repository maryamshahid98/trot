import { useAuth } from '../auth/AuthContext';
import { useQuery, qs } from '../lib/useApi';
import { useBranch } from '../lib/branch';
import type { Option } from '../lib/branch';
import type { Arena, RideType, Staff } from '../lib/types';
import { label } from '../lib/format';

export const opts = (list: readonly string[]): Option[] => list.map((v) => ({ value: v, label: label(v) }));

/** Arenas, coaches and the like, loaded for the current branch as dropdown options. */
export function useArenas() {
  const { branchId } = useBranch();
  const { can } = useAuth();
  const q = useQuery<{ arenas: Arena[] }>(branchId && can('GET /arenas') ? `/arenas${qs({ branchId })}` : null);
  return { ...q, options: (q.data?.arenas ?? []).map((a) => ({ value: a.id, label: `${a.name} (up to ${a.maxCapacity})` })) };
}
/** The branch's ride types (beach ride, desert ride), as options. A switched-off one is still offered, so a horse approved for it can be seen. */
export function useRideTypes() {
  const { branchId } = useBranch();
  const { can } = useAuth();
  const q = useQuery<{ rideTypes: RideType[] }>(branchId && can('GET /ride-types') ? `/ride-types${qs({ branchId, includeInactive: 'true' })}` : null);
  return { ...q, options: (q.data?.rideTypes ?? []).map((t) => ({ value: t.id, label: t.active ? t.name : `${t.name} (switched off)` })) };
}
export function useStaff(role?: string) {
  const { branchId } = useBranch();
  const { can } = useAuth();
  const q = useQuery<{ staff: Staff[] }>(branchId && can('GET /staff') ? `/staff${qs({ branchId, role })}` : null);
  return { ...q, options: (q.data?.staff ?? []).map((s) => ({ value: s.id, label: `${s.fullName} · ${label(s.role)}` })), /** Just the names, for a list where everyone has the same role. */ nameOptions: (q.data?.staff ?? []).map((s) => ({ value: s.id, label: s.fullName })) };
}
