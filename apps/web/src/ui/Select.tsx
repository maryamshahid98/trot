import { Children, Fragment, isValidElement, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyEvent, ReactElement, ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Opt { value: string; label: string; disabled: boolean }
interface Place { left: number; width: number; top?: number; bottom?: number; maxHeight: number }

const CHEVRON = 'M6 9l6 6 6-6';
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
const Glyph = ({ d, size = 18 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

/** The options are written as <option> elements, as for a plain dropdown; this reads them, wherever they sit (lists, fragments). */
function collect(children: ReactNode, out: Opt[] = []): Opt[] {
  Children.forEach(children, (c) => {
    if (!isValidElement(c)) return;
    const el = c as ReactElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>;
    if (el.type === 'option') {
      const text = Children.toArray(el.props.children).map(String).join('');
      out.push({ value: String(el.props.value ?? text), label: text, disabled: !!el.props.disabled });
    } else if (el.type === Fragment || el.props.children) collect(el.props.children, out);
  });
  return out;
}

/**
 * The app's dropdown. It is used like a plain <select> (value, onChange(e.target.value), <option> children), but the list is ours:
 * rounded, in the app's colours, with the chosen item ticked, and it works from the keyboard (arrows, Enter, Escape, typing a letter).
 */
export function Select({ value, onChange, children, id, className, disabled, 'aria-label': ariaLabel }: {
  value: string | number; onChange: (e: { target: { value: string } }) => void; children?: ReactNode;
  id?: string; className?: string; disabled?: boolean; 'aria-label'?: string;
}) {
  const options = collect(children).filter((o) => !(o.value === '' && o.disabled));
  const current = String(value);
  const chosen = options.find((o) => o.value === current);
  const prompt = options.find((o) => o.value === '');
  const showPrompt = !chosen || (chosen.value === '' && /^(choose|select|none)/i.test(chosen.label));
  const text = chosen && !(chosen.value === '' && showPrompt) ? chosen.label : (prompt?.label ?? '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();

  const show = () => {
    const el = button.current;
    if (!el || disabled) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const wanted = Math.min(options.length * 42 + 14, 320);
    const up = below < wanted && above > below;
    setPlace({ left: r.left, width: Math.max(r.width, 200), ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }), maxHeight: Math.max(140, Math.min(320, up ? above : below)) });
    setActive(Math.max(0, options.findIndex((o) => o.value === current)));
    setOpen(true);
  };
  const close = () => setOpen(false);
  const pick = (o: Opt) => { if (o.disabled) return; onChange({ target: { value: o.value } }); close(); button.current?.focus(); };
  const move = (from: number, step: 1 | -1) => {
    for (let i = from + step; i >= 0 && i < options.length; i += step) if (!options[i]!.disabled) return i;
    return from;
  };

  useEffect(() => {
    if (!open) return undefined;
    const outside = (e: MouseEvent) => { const t = e.target as Node; if (!button.current?.contains(t) && !list.current?.contains(t)) close(); };
    const away = (e: Event) => { if (!list.current?.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', outside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', away, true);
    return () => { document.removeEventListener('mousedown', outside); window.removeEventListener('resize', close); window.removeEventListener('scroll', away, true); };
  }, [open]);
  useEffect(() => { if (open) list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [open, active]);

  const key = (e: ReactKeyEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(move(active, 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(move(active, -1)); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(move(-1, 1)); }
    else if (e.key === 'End') { e.preventDefault(); setActive(move(options.length, -1)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = options[active]; if (o) pick(o); }
    else if (e.key === 'Tab') close();
    else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(), at: now };
      const hit = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text));
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <>
      <button ref={button} type="button" id={id} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={ariaLabel}
        disabled={disabled} className={`sel-btn${className ? ` ${className}` : ''}${showPrompt ? ' ph' : ''}`} onClick={() => (open ? close() : show())} onKeyDown={key}>
        <span className="sel-v">{text}</span>
        <Glyph d={CHEVRON} />
      </button>
      {open && place && createPortal(
        <ul ref={list} id={listId} role="listbox" className="sel-list" style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}>
          {options.map((o, i) => (
            <li key={`${o.value}-${i}`} role="option" aria-selected={o.value === current} aria-disabled={o.disabled || undefined} data-i={i}
              className={`sel-opt${i === active ? ' hot' : ''}${o.value === '' ? ' ph' : ''}`} onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)}>
              <span>{o.label}</span>
              {o.value === current && <Glyph d={CHECK} size={16} />}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </>
  );
}
