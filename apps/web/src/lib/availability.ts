import { qs, useQuery } from './useApi';

export interface Free { id: string; name: string; free: boolean; reasons: string[]; /** The arena's own coaches, if it has any. */ coachIds?: string[] }
export interface Availability { coaches: Free[]; arenas: Free[] }

/** Who and where is free for a time. Pass startsAt as null to wait until a time is chosen. */
export function useAvailability(p: { branchId: string | null; startsAt: string | null; endsAt?: string; excludeId?: string; minLevel?: string; format?: string }) {
  return useQuery<Availability>(p.branchId && p.startsAt ? `/schedule/availability${qs({ ...p, startsAt: p.startsAt })}` : null);
}

/**
 * The choices for a list: only what is free. `current` (what the session has now) always stays. With `includeBusy`
 * (a manager who typed an override reason) the busy ones are offered too, each saying why.
 */
export function freeOptions(list: Free[] | undefined, current: string | undefined, includeBusy: boolean) {
  return (list ?? []).filter((x) => x.free || x.id === current || includeBusy)
    .map((x) => ({ value: x.id, label: x.free ? x.name : `${x.name} (busy: ${x.reasons.join(' ')})` }));
}
/** The arena's own coaches, if the chosen arena has any. */
export const arenaCoaches = (data: Availability | null | undefined, arenaId: string): string[] => data?.arenas.find((a) => a.id === arenaId)?.coachIds ?? [];
/** Where an arena has its own coaches, only those are offered; a manager with an override reason sees everyone. */
export function coachesFor(data: Availability | null | undefined, arenaId: string, override: boolean): Free[] | undefined {
  const own = arenaCoaches(data, arenaId);
  return own.length && !override ? data?.coaches.filter((c) => own.includes(c.id)) : data?.coaches;
}
export const busyText = (list: Free[] | undefined, current?: string) =>
  (list ?? []).filter((x) => !x.free && x.id !== current).map((x) => `${x.name}: ${x.reasons.join(' ')}`).join(' · ');
