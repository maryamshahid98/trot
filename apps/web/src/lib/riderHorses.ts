import { useEffect, useState } from 'react';
import { get } from '../api/client';
import { qs } from './useApi';

/** The horse a rider already has in a session, and the ones still free for them (the first is given on booking). */
export interface RiderHorses { mine: string | null; free: string[]; needsWeight: boolean }
/** Sessions asked about in one request, to keep the address short. */
const AT_ONCE = 50;

export function useRiderHorses(riderId: string, ids: string[]): Record<string, RiderHorses> {
  const [found, setFound] = useState<Record<string, RiderHorses>>({});
  const key = [...new Set(ids)].sort().join(',');
  useEffect(() => {
    let on = true;
    const all = key ? key.split(',') : [];
    void (async () => {
      const next: Record<string, RiderHorses> = {};
      for (let i = 0; i < all.length; i += AT_ONCE) {
        const r = await get<{ sessions: ({ id: string } & RiderHorses)[] }>(`/horses/free${qs({ riderId, ids: all.slice(i, i + AT_ONCE).join(',') })}`);
        for (const s of r.sessions) next[s.id] = { mine: s.mine, free: s.free, needsWeight: s.needsWeight };
      }
      if (on) setFound(next);
    })().catch(() => {}); // the list still works without the horse names
    return () => { on = false; };
  }, [riderId, key]);
  return found;
}

/** One line saying which horse the rider will get. */
export function horseLine(h: RiderHorses | undefined): string {
  if (!h) return 'Looking for a free horse…';
  if (h.mine) return `Already has ${h.mine}`;
  if (h.needsWeight) return 'Add the rider’s weight (Riders, Edit) so a horse can be given';
  if (!h.free.length) return 'No free horse suits this rider';
  return `Will get ${h.free[0]}${h.free.length > 1 ? ` · also free: ${h.free.slice(1).join(', ')}` : ''}`;
}
