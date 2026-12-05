import { useState } from 'react';
import { api, post } from '../api/client';
import { busyText, coachesFor, freeOptions, useAvailability } from '../lib/availability';
import { LEVELS } from '../constants';
import { useBranch } from '../lib/branch';
import { fromMinor, isoToLocalInput, toMinor, zonedToIso } from '../lib/format';
import type { Occurrence } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import type { FieldDef, Values } from '../ui/FormDialog';
import { useToast } from '../ui/kit';
import { opts } from '../ui/pickers';

const OVERRIDE: FieldDef = { name: 'overrideReason', label: 'Manager override reason', type: 'text', hint: 'Only to knowingly override a clash, a closure, staff leave, the arena’s size or levels, or opening hours. Managers and owners only.' };
const overrideOf = (v: Values) => (typeof v.overrideReason === 'string' && v.overrideReason.trim() ? { override: { reason: v.overrideReason.trim() } } : {});

/** Move, re-staff or edit a session that has not started. Only what changed is sent. */
export function EditSessionDialog({ occ, onClose, onDone }: { occ: Occurrence; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { branchId } = useBranch();
  const ride = occ.rideTypeId !== null;
  const initial: Record<string, string> = {
    title: occ.title, arenaId: occ.arenaId, coachId: occ.coachId, minLevel: occ.minLevel, startsAt: isoToLocalInput(occ.startsAt), endsAt: isoToLocalInput(occ.endsAt),
    capacity: String(occ.capacity), price: fromMinor(occ.priceMinor),
  };
  const [v, setValues] = useState<Values>(initial);
  // The lists follow the time typed in: only coaches and places free then are offered.
  const start = String(v.startsAt ?? initial.startsAt);
  const end = ride ? undefined : String(v.endsAt ?? initial.endsAt);
  const free = useAvailability({ branchId, startsAt: start.length >= 16 ? zonedToIso(start) : null, ...(end && end.length >= 16 && end > start ? { endsAt: zonedToIso(end) } : {}), excludeId: occ.id });
  const override = typeof v.overrideReason === 'string' && v.overrideReason.trim() !== '';
  const coachList = coachesFor(free.data, String(v.arenaId ?? initial.arenaId), override);
  const busyCoaches = busyText(coachList);
  const fields: FieldDef[] = [
    ...(ride ? [] : [{ name: 'title', label: 'Title', type: 'text', required: true } as const]),
    { name: 'arenaId', label: ride ? 'Route or location' : 'Arena', type: 'select', options: freeOptions(free.data?.arenas, occ.arenaId, override), required: true, hint: 'Only places that are free at this time are listed.' },
    { name: 'coachId', label: ride ? 'Guide' : 'Coach', type: 'select', options: freeOptions(coachList, occ.coachId, override), required: true,
      hint: busyCoaches ? `Not free at this time: ${busyCoaches} A manager can still choose one by giving an override reason.` : 'Only people who are free at this time are listed.' },
    ...(ride ? [] : [{ name: 'minLevel', label: 'Level', type: 'select', options: opts(LEVELS) } as const]),
    { name: 'startsAt', label: 'Starts', type: 'datetime', required: true, hint: ride ? 'The ride keeps its length.' : undefined },
    ...(ride ? [] : [{ name: 'endsAt', label: 'Ends', type: 'datetime', required: true } as const]),
    { name: 'capacity', label: 'Places', type: 'number', required: true, min: 1, hint: occ.booked ? `${occ.booked} booked. Booked riders are told about a new time, place or coach.` : undefined },
    ...(ride ? [] : [{ name: 'price', label: 'Price (AED, VAT included)', type: 'money', min: 0 } as const]),
    OVERRIDE,
  ];
  return (
    <FormDialog title={ride ? 'Change this ride' : 'Change this class'} fields={fields} initial={initial} onValues={setValues} submit="Check and save" onClose={onClose} onDone={onDone}
      onSubmit={async (v) => {
        const body: Record<string, unknown> = {};
        const changed = (k: string) => v[k] !== undefined && v[k] !== initial[k];
        for (const k of ['title', 'arenaId', 'coachId', 'minLevel'] as const) if (changed(k)) body[k] = v[k];
        if (changed('startsAt')) body.startsAt = zonedToIso(String(v.startsAt));
        if (!ride && (changed('startsAt') || changed('endsAt'))) body.endsAt = zonedToIso(String(v.endsAt));
        if (changed('capacity')) body.capacity = Number(v.capacity);
        if (!ride && changed('price')) body.priceMinor = toMinor(String(v.price || 0));
        if (Object.keys(body).length === 0) throw new Error('Nothing has changed yet.');
        const r = await api<{ ridersTold: number; horsesFreed: number }>('PATCH', `/schedule/${occ.id}`, { ...body, ...overrideOf(v) });
        toast(`${ride ? 'Ride' : 'Class'} updated.${r.ridersTold ? ` ${r.ridersTold} riders will be told.` : ''}${r.horsesFreed ? ' Assign the horses again.' : ''}`);
      }} />
  );
}

export function PublishDialog({ occ, onClose, onDone }: { occ: Occurrence; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  return (
    <FormDialog title={`Publish ${occ.title}`} fields={[OVERRIDE]} submit="Check and publish" onClose={onClose} onDone={onDone}
      onSubmit={async (v) => { await post(`/schedule/${occ.id}/publish`, overrideOf(v)); toast('Published. Riders can now be booked.'); }} />
  );
}
