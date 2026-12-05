import { DateField } from './DateField';
import { MultiSelect } from './MultiSelect';
import { Select } from './Select';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError } from '../api/client';
import { Btn, Modal, useToast } from './kit';
import { errorText, fieldMessage } from '../lib/useApi';
import { tr } from '../i18n';

export type FieldDef = FieldShape & { /** Show this field only when this returns true for the answers so far. */ showIf?: (v: Values) => boolean };
type FieldShape =
  | { name: string; label: string; type: 'text' | 'password' | 'email' | 'tel' | 'date' | 'datetime' | 'time'; required?: boolean; hint?: string }
  | { name: string; label: string; type: 'number' | 'money'; required?: boolean; hint?: string; min?: number; max?: number }
  | { name: string; label: string; type: 'textarea'; required?: boolean; hint?: string }
  | { name: string; label: string; type: 'checkbox'; hint?: string }
  | { name: string; label: string; type: 'radio'; options: { value: string; label: string }[]; hint?: string }
  | { name: string; label: string; type: 'select'; options: { value: string; label: string }[]; required?: boolean; hint?: string; blank?: string }
  | { name: string; label: string; type: 'checks'; options: { value: string; label: string }[]; hint?: string; required?: boolean }
  | { name: string; label: string; type: 'slots'; required?: boolean; hint?: string; none?: string; first?: string }
  | { name: string; label: string; type: 'multiselect'; options: { value: string; label: string }[]; required?: boolean; hint?: string; blank?: string };

/** A part of the day, as 24-hour clock times: { from: '08:00', to: '11:00' }. */
export interface Slot { from: string; to: string }
export type Values = Record<string, string | boolean | string[] | Slot[]>;

/** One dialog for every simple form. The caller turns the typed values into the API's body, so each screen stays small. */
export function FormDialog({ title, fields, initial = {}, submit = 'Save', onSubmit, onClose, onDone, done, wide, extra, intro, onValues }: {
  /** Said in a message once saved. Left out where the screen words its own. */
  done?: string;
  title: string; fields: FieldDef[]; initial?: Values; submit?: string; wide?: boolean; extra?: ReactNode; intro?: ReactNode;
  onSubmit: (v: Values) => Promise<unknown>; onClose: () => void; onDone: () => void;
  /** Called with the answers after each change. */
  onValues?: (v: Values) => void;
}) {
  const start: Values = {};
  for (const f of fields) start[f.name] = initial[f.name] ?? (f.type === 'checkbox' ? false : f.type === 'checks' || f.type === 'slots' || f.type === 'multiselect' ? [] : '');
  const [v, setV] = useState<Values>(start);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const set = (n: string, x: string | boolean | string[] | Slot[]) => {
    const next = { ...v, [n]: x };
    setV(next);
    onValues?.(next);
  };

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null); setProblems({});
    try { await onSubmit(v); if (done) toast(tr(done)); onDone(); }
    catch (err) {
      // What a field on this form can show is shown there only; the bottom says the rest, or points up to the fields.
      const here = new Set(fields.filter((f) => !f.showIf || f.showIf(v)).map((f) => f.name));
      const marked = err instanceof ApiError ? err.problems.filter((p) => p.field && here.has(p.field)) : [];
      setProblems(Object.fromEntries(marked.map((p) => [p.field, p.message])));
      const others = err instanceof ApiError && marked.length ? err.problems.filter((p) => !marked.includes(p)) : [];
      setError(!marked.length ? errorText(err) : others.length ? [...new Set(others.map((p) => (p.field ? fieldMessage(p.field, p.message) : p.message)))].join(' ') : tr('Please correct the marked fields.'));
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose} wide={wide}>
      <form onSubmit={go} className="form" noValidate>
        {intro}
        {fields.filter((f) => !f.showIf || f.showIf(v)).map((f) => {
          const id = `f-${f.name}`;
          const err = problems[f.name];
          const req = 'required' in f && f.required;
          return (
            <div className="field" key={f.name}>
              {f.type !== 'checkbox' && <label htmlFor={id}>{tr(f.label)}{req ? ' *' : ''}</label>}
              {f.type === 'textarea' ? (
                <textarea id={id} rows={3} value={v[f.name] as string} onChange={(e) => set(f.name, e.target.value)} />
              ) : f.type === 'select' ? (
                <Select id={id} value={v[f.name] as string} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="">{tr(f.blank ?? 'Choose…')}</option>
                  {f.options.map((o) => <option key={o.value} value={o.value}>{tr(o.label)}</option>)}
                </Select>
              ) : f.type === 'checkbox' ? (
                <label className="check"><input id={id} type="checkbox" checked={v[f.name] as boolean} onChange={(e) => set(f.name, e.target.checked)} />{tr(f.label)}</label>
              ) : f.type === 'radio' ? (
                <div id={id} className="checks" role="radiogroup" aria-label={tr(f.label)}>
                  {f.options.map((o) => <label className="check" key={o.value}><input type="radio" name={id} checked={v[f.name] === o.value} onChange={() => set(f.name, o.value)} />{tr(o.label)}</label>)}
                </div>
              ) : f.type === 'checks' ? (
                <div className="checks">
                  {f.options.map((o) => {
                    const on = (v[f.name] as string[]).includes(o.value);
                    return <label className="check" key={o.value}><input type="checkbox" checked={on} onChange={() => set(f.name, on ? (v[f.name] as string[]).filter((x) => x !== o.value) : [...(v[f.name] as string[]), o.value])} />{tr(o.label)}</label>;
                  })}
                </div>
              ) : f.type === 'multiselect' ? (
                <MultiSelect id={id} value={v[f.name] as string[]} options={f.options} blank={f.blank} onChange={(x) => set(f.name, x)} />
              ) : f.type === 'slots' ? (
                <SlotsField id={id} value={v[f.name] as Slot[]} onChange={(x) => set(f.name, x)} none={f.none} first={f.first} />
              ) : f.type === 'date' || f.type === 'time' || f.type === 'datetime' ? (
                <DateField id={id} type={f.type === 'datetime' ? 'datetime-local' : f.type} value={v[f.name] as string} required={req} onChange={(e) => set(f.name, e.target.value)} />
              ) : (
                <input id={id} value={v[f.name] as string}
                  type={f.type === 'money' ? 'number' : f.type}
                  step={f.type === 'money' ? '0.01' : f.type === 'number' ? '1' : undefined}
                  min={'min' in f ? f.min : undefined} max={'max' in f ? f.max : undefined}
                  onChange={(e) => set(f.name, e.target.value)} />
              )}
              {'hint' in f && f.hint && <span className="hint">{tr(f.hint)}</span>}
              {err && <span className="error">{fieldMessage(f.name, err, tr(f.label))}</span>}
            </div>
          );
        })}
        {extra}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" type="submit" disabled={busy}>{tr(busy ? 'Saving…' : submit)}</Btn>
        </div>
      </form>
    </Modal>
  );
}

/** The parts of the day something is open: a from and a to time each, with a button for another. Empty means no limit. */
function SlotsField({ id, value, onChange, none = 'No limit: open all day.', first = 'Add opening hours' }: { id: string; value: Slot[]; onChange: (v: Slot[]) => void; none?: string; first?: string }) {
  const change = (i: number, key: 'from' | 'to', x: string) => onChange(value.map((s, k) => (k === i ? { ...s, [key]: x } : s)));
  return (
    <div id={id} className="hours-slots">
      {value.length === 0 && <span className="hint">{tr(none)}</span>}
      {value.map((s, i) => (
        <div className="hours-slot" key={i}>
          <DateField className="hours-time" type="time" aria-label={`${tr('Opens at')} ${i + 1}`} value={s.from} onChange={(e) => change(i, 'from', e.target.value)} />
          <span>{tr('to')}</span>
          <DateField className="hours-time" type="time" aria-label={`${tr('Closes at')} ${i + 1}`} value={s.to} onChange={(e) => change(i, 'to', e.target.value)} />
          <Btn small kind="danger" onClick={() => onChange(value.filter((_, k) => k !== i))}>Remove</Btn>
        </div>
      ))}
      <div><Btn small onClick={() => onChange([...value, value.length ? { from: '17:00', to: '20:00' } : { from: '08:00', to: '12:00' }])}>{value.length ? 'Add another slot' : first}</Btn></div>
    </div>
  );
}
