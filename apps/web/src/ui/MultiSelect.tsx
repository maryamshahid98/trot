import { useEffect, useRef } from 'react';
import { tr } from '../i18n';

/** A dropdown where several things can be ticked. It shows what is chosen, or the blank text when nothing is. */
export function MultiSelect({ id, value, options, onChange, blank = 'Choose…', 'aria-label': ariaLabel }: {
  id?: string; value: string[]; options: { value: string; label: string }[]; onChange: (v: string[]) => void; blank?: string; 'aria-label'?: string;
}) {
  const box = useRef<HTMLDetailsElement>(null);
  // Clicking anywhere else, or pressing Escape, closes the list.
  useEffect(() => {
    const away = (e: Event) => { const d = box.current; if (d?.open && !d.contains(e.target as Node)) d.open = false; };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && box.current?.open) box.current.open = false; };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, []);
  const names = options.filter((o) => value.includes(o.value)).map((o) => tr(o.label));
  return (
    <details className="multi" ref={box}>
      <summary id={id} aria-label={ariaLabel} className={`sel-btn${names.length ? '' : ' ph'}`}>
        <span className="sel-v">{names.length ? names.join(', ') : tr(blank)}</span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </summary>
      <div className="multi-list">
        {options.length === 0 && <span className="hint">{tr('Nothing to choose from.')}</span>}
        {options.map((o) => {
          const on = value.includes(o.value);
          return (
            <label className="check" key={o.value}>
              <input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])} />
              {tr(o.label)}
            </label>
          );
        })}
      </div>
    </details>
  );
}
