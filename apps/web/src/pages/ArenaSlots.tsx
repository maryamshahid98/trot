import { useState } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { fmtDate, fmtDateTime, dayStartIso, todayLocal } from '../lib/format';
import type { Arena } from '../lib/types';
import { errorText } from '../lib/useApi';
import { FormDialog } from '../ui/FormDialog';
import type { Slot, Values } from '../ui/FormDialog';
import { Btn, Modal, Table, useToast } from '../ui/kit';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SUGGESTED_MONTHS = 3;
const MONTHS = [1, 2, 3, 6, 12];

interface Result { created: number; removed: number; unavailable: number; until: string | null; affected: { slotId: string; startsAt: string; riders: string[] }[] }

/** An arena's timings and how far ahead its slots are made. What would change is shown before anything is saved. */
export function ArenaSlots({ arena, onClose, onDone }: { arena: Arena; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [values, setValues] = useState<Values>(() => ({
    // A first set-up starts at the suggested horizon; afterwards the club's own choice is shown.
    months: String(arena.autoMonths ?? SUGGESTED_MONTHS),
    hours: arena.hours as Slot[],
    minutes: String(arena.slotMinutes ?? 60),
    weekdays: (arena.slotWeekdays ?? WEEKDAYS.map((_, i) => i)).map(String),
    from: todayLocal(),
  }));
  const [check, setCheck] = useState<{ body: Record<string, unknown>; result: Result } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `/arenas/${arena.id}/slot-schedule`;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await post<Result>(url, check!.body);
      toast(r.until ? `${r.created} slots added, ${r.removed} removed` : 'Saved. Slots are now opened by hand.');
      onDone();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }

  if (!check) {
    return (
      <FormDialog title={`${tr('Timings and slots')}: ${arena.name}`} submit="Check changes" onClose={onClose} onDone={() => undefined} initial={values}
        extra={!arena.coaches.length && <div className="note">{tr('Assign a coach to this arena first (Edit): every slot needs one.')}</div>}
        fields={[
          { name: 'months', label: 'How many months of slots should we keep ready?', type: 'select', required: true, hint: 'We suggest 3: enough for weekly plans, with little to redo when timings change. New days are added every day.',
            options: [...MONTHS.map((m) => ({ value: String(m), label: `${m} ${m === 1 ? 'month' : 'months'}${m === SUGGESTED_MONTHS ? ' (suggested)' : ''}` })), { value: '0', label: 'Do not create slots automatically' }] },
          { name: 'hours', label: 'Arena Timings', type: 'slots', hint: 'The same every open day. A slot must end by closing time.' },
          { name: 'minutes', label: 'Slot length (minutes)', type: 'number', required: true, min: 15 },
          { name: 'weekdays', label: 'Open days', type: 'checks', options: WEEKDAYS.map((d, i) => ({ value: String(i), label: d })), hint: 'Untick a weekly closed day.' },
          { name: 'from', label: 'Apply from', type: 'date', required: true, hint: 'Slots before this date stay as they are.' },
        ]}
        onSubmit={async (v) => {
          const body = {
            monthsAhead: Number(v.months), minutes: Number(v.minutes), weekdays: (v.weekdays as string[]).map(Number),
            hours: (v.hours as Slot[]).filter((x) => x.from && x.to), from: v.from,
          };
          const result = await post<Result>(url, { ...body, dryRun: true });
          setValues(v);
          setCheck({ body, result });
        }} />
    );
  }

  const r = check.result;
  return (
    <Modal title={`${tr('Check before saving')}: ${arena.name}`} onClose={onClose} wide>
      <div className="form">
        {r.until ? (
          <div className="note" role="status">
            <b>{r.created}</b> {tr('slots will be added')}, <b>{r.removed}</b> {tr('empty slots removed')}. {tr('Ready up to')} {fmtDate(dayStartIso(r.until))}.
            {r.unavailable > 0 && <><br />{r.unavailable} {tr('times are left out: the arena is closed, the coach is busy or away, or the slot was closed by staff.')}</>}
          </div>
        ) : <div className="note">{tr('No more slots will be created automatically. Slots already there stay.')}</div>}
        {r.affected.length > 0 && (
          <>
            <p><b>{r.affected.length}</b> {tr('booked slots fall outside the new timings. They are kept: open each on the Slots screen to move or cancel the bookings, or leave it as a one-off.')}</p>
            <Table rowKey={(a) => a.slotId} rows={r.affected} cols={[{ head: 'Slot', cell: (a) => fmtDateTime(a.startsAt) }, { head: 'Riders', cell: (a) => a.riders.join(', '), width: '2fr' }]} />
          </>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={() => setCheck(null)}>Back</Btn>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</Btn>
        </div>
      </div>
    </Modal>
  );
}
