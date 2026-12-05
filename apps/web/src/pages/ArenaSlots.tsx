import { post } from '../api/client';
import { tr } from '../i18n';
import { todayLocal } from '../lib/format';
import type { Arena } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import type { Slot, Values } from '../ui/FormDialog';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** An arena's opening times and open days. The booking calendar works the free times out from them. */
export function ArenaSlots({ arena, onClose, onDone }: { arena: Arena; onClose: () => void; onDone: () => void }) {
  const initial: Values = { hours: arena.hours as Slot[], weekdays: (arena.slotWeekdays ?? WEEKDAYS.map((_, i) => i)).map(String) };

  return (
    <FormDialog done="Arena timings saved" title={`${tr('Timings')}: ${arena.name}`} onClose={onClose} onDone={onDone} initial={initial}
      extra={!arena.coaches.length && <div className="note">{tr('Assign a coach to this arena (Edit): without one no time can be booked.')}</div>}
      fields={[
        { name: 'hours', label: 'Arena Timings', type: 'slots', none: 'No timings: nothing can be booked here.', hint: 'The same every open day. A ride must end by closing time.' },
        { name: 'weekdays', label: 'Open days', type: 'checks', options: WEEKDAYS.map((d, i) => ({ value: String(i), label: d })), hint: 'Untick a weekly closed day.' },
      ]}
      onSubmit={async (v) => {
        await post(`/arenas/${arena.id}/slot-schedule`, {
          monthsAhead: 0, minutes: arena.slotMinutes ?? 60, weekdays: (v.weekdays as string[]).map(Number),
          hours: (v.hours as Slot[]).filter((x) => x.from && x.to), from: todayLocal(),
        });
      }} />
  );
}
