import { tr } from '../i18n';
import { label } from './format';
import { qs, useQuery } from './useApi';

interface Level { level: string; maxRiderWeightKg: number | null; minRiderAge: number | null }

/** One line saying what the chosen level brings with it, as set under Administration, Horse levels. */
export function useLevelLine(branchId: string | null): (level: unknown) => string {
  const q = useQuery<{ levels: Level[] }>(branchId ? `/horse-levels${qs({ branchId })}` : null);
  return (level) => {
    const l = q.data?.levels.find((x) => x.level === level);
    if (!l) return tr('Limits come from Administration, Horse levels.');
    const parts = [
      l.minRiderAge === null ? null : `${tr('youngest')} ${l.minRiderAge} ${tr('years')}`,
      l.maxRiderWeightKg === null ? null : `${tr('heaviest')} ${l.maxRiderWeightKg} kg`,
    ].filter(Boolean);
    return `${label(l.level)}: ${parts.length ? parts.join(', ') : tr('No limits set')}`;
  };
}
