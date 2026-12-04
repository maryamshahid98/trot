import { useBranch } from './branch';
import { setLevelNames } from './format';
import { qs, useQuery } from './useApi';

/** Loads the club's names for the skill levels. The key changes when there are any, so screens already drawn are drawn again. */
export function useLevelNames(): string {
  const { branchId } = useBranch();
  const q = useQuery<{ levels: { level: string; name: string | null }[] }>(branchId ? `/skill-levels${qs({ branchId })}` : null);
  const names = Object.fromEntries((q.data?.levels ?? []).filter((l) => l.name).map((l) => [l.level, l.name!]));
  setLevelNames(names);
  return JSON.stringify(names);
}
