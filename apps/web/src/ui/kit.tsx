import { createContext, useCallback, useContext, useEffect, useState, useRef } from 'react';
import type { ReactNode } from 'react';
import { errorText } from '../lib/useApi';
import { label } from '../lib/format';
import { tr } from '../i18n';

// ---------- layout ----------
export function PageHead({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="head">
      <div className="head-text">
        <h1 className="title">{tr(title)}</h1>
        {sub && <span className="sub">{sub}</span>}
      </div>
      <div className="actions">{actions}</div>
    </div>
  );
}
export function Card({ title, actions, children, flex }: { title?: string; actions?: ReactNode; children: ReactNode; flex?: boolean }) {
  return (
    <section className={`card${flex ? ' fill' : ''}`}>
      {(title || actions) && (
        <div className="card-head">
          <h2 className="card-title">{title ? tr(title) : title}</h2>
          <div className="actions">{actions}</div>
        </div>
      )}
      {children}
    </section>
  );
}
export const Stat = ({ label: l, value, sub, hot, tone }: { label: string; value: string; sub?: string; hot?: boolean; tone?: 'indigo' | 'coral' }) => (
  <div className={`stat${tone ? ` ${tone}` : hot ? ' hot' : ''}`}>
    <span className="stat-l">{tr(l)}</span>
    <span className="stat-v">{value}</span>
    {sub && <span className="stat-s">{sub}</span>}
  </div>
);
export const Row = ({ children }: { children: ReactNode }) => <div className="row">{children}</div>;
export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} className={`tab${t.id === value ? ' on' : ''}`} onClick={() => onChange(t.id)}>{tr(t.label)}{t.count !== undefined && <span className="tab-n">{t.count}</span>}</button>
      ))}
    </div>
  );
}

// ---------- buttons and badges ----------
type BtnProps = { children: ReactNode; onClick?: () => void; kind?: 'primary' | 'plain' | 'danger'; small?: boolean; disabled?: boolean; type?: 'button' | 'submit'; label?: string };
export const Btn = ({ children, onClick, kind = 'plain', small, disabled, type = 'button', label: name }: BtnProps) => (
  <button type={type} className={`btn2 ${kind}${small ? ' small' : ''}`} onClick={onClick} disabled={disabled} aria-label={name}>{typeof children === 'string' ? tr(children) : children}</button>
);
const TONES: Record<string, string> = {
  sent: 'good', queued: 'warn', sending: 'warn', failed: 'bad', paid: 'good', issued: 'warn', voided: 'bad', passed: 'good', below: 'bad',
  confirmed: 'good', active: 'good', available: 'good', verified: 'good', approved: 'good', completed: 'good', published: 'good', closed: 'good', checked_in: 'good',
  pending_office_payment: 'warn', in_review: 'warn', not_approved: 'bad', Late: 'warn', Published: 'good', Draft: 'warn', 'Not created': 'bad', Available: 'good', pending: 'warn', awaiting_approval: 'warn', requested: 'warn', draft: 'warn', pending_review: 'warn', resting: 'warn', frozen: 'warn', submitted: 'warn', open: 'warn', medium: 'warn',
  cancelled: 'bad', no_show: 'bad', rejected: 'bad', suspended: 'bad', injured: 'bad', medical_hold: 'bad', expired: 'bad', locked: 'bad', critical: 'bad', high: 'bad', reopened: 'bad',
};
export const Badge = ({ value }: { value: string }) => <span className={`badge ${TONES[value] ?? 'neutral'}`}>{tr(label(value))}</span>;

// ---------- tables ----------
/** One look for every cell: nothing there shows a dash, and a long text is cut at two lines with the whole of it on hover. */
function value(v: ReactNode, isAction: boolean): ReactNode {
  if (isAction) return v;
  if (v === null || v === undefined || v === false || v === '') return <span className="dash" aria-label="none">—</span>;
  if (typeof v === 'string' || typeof v === 'number') return <span className="clamp" title={String(v)}>{v}</span>;
  return v;
}
/** A click on any of these, inside a row, is for that control (a menu, a dropdown, a date picker, a button) and never opens the row. */
const BUSY = 'summary, details, .sel-btn, .sel-list, .dp, a, input, textarea, label, button:not(.row-open)';
export interface Col<R> { head: string; cell: (r: R) => ReactNode; width?: string; right?: boolean }
export function Table<R>({ cols, rows, empty = 'Nothing to show.', onRow, rowKey }: { cols: Col<R>[]; rows: R[]; empty?: string; onRow?: (r: R) => void; rowKey: (r: R) => string }) {
  if (rows.length === 0) return <Empty>{tr(empty)}</Empty>;
  // One grid for the whole table, so every row shares the same columns. A column never gets narrower than its widest
  // unbreakable content (a badge, a button), so cells cannot spill into their neighbours.
  const grid = cols.map((c) => `minmax(min-content, ${c.width ?? '1fr'})`).join(' ');
  const cell = (c: Col<R>) => (c.right ? 'end' : undefined);
  return (
    <div className="table-wrap">
      <div className="table" role="table" style={{ gridTemplateColumns: grid }}>
        <div className="tr th" role="row">
          {cols.map((c) => <span key={c.head} role="columnheader" className={cell(c)}>{tr(c.head)}</span>)}
        </div>
        {rows.map((r) => (
          <div key={rowKey(r)} className={`tr${onRow ? ' click' : ''}`} role="row" onClick={onRow ? (e) => { if (!(e.target as HTMLElement).closest(BUSY)) onRow(r); } : undefined}>
            {cols.map((c, i) => (
              <span key={c.head} role="cell" className={cell(c)} data-label={tr(c.head)}>
                {/* A row that opens something has a real button in its first cell, so the keyboard can reach it. The click bubbles to the row. */}
                {onRow && i === 0 ? <button type="button" className="row-open">{c.cell(r)}</button> : value(c.cell(r), c.head === '')}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- loading and errors ----------
/** Grey bars where the content will appear, so the page does not jump when the data arrives. */
export const Skeleton = () => (
  <div className="skeleton" role="status" aria-busy="true" aria-label="Loading">
    <span /><span /><span />
  </div>
);

export function Load<T>({ q, children }: { q: { data: T | null; error: string | null; loading: boolean }; children: (d: T) => ReactNode }) {
  if (q.error) return <div className="error" role="alert">{q.error}</div>;
  if (q.data === null) return q.loading ? <Skeleton /> : <Empty>Nothing to show.</Empty>;
  return <>{children(q.data)}</>;
}

// ---------- messages ----------
const NEXT_TOAST = 'saddlio.toast';
/** For a save that reloads the page: the message is shown by the page that comes back. */
export const toastAfterReload = (text: string) => sessionStorage.setItem(NEXT_TOAST, text);
interface Toast { id: number; text: string; bad: boolean }
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>(() => {
    const text = sessionStorage.getItem(NEXT_TOAST);
    return text ? [{ id: 0, text, bad: false }] : [];
  });
  const push = useCallback((text: string, bad = false) => {
    const id = Date.now() + Math.random();
    setItems((a) => [...a, { id, text, bad }]);
    setTimeout(() => setItems((a) => a.filter((t) => t.id !== id)), bad ? 7000 : 3500);
  }, []);
  // The message carried over a reload is dropped from storage and taken off the screen like any other.
  useEffect(() => {
    sessionStorage.removeItem(NEXT_TOAST);
    const timer = setTimeout(() => setItems((a) => a.filter((t) => t.id !== 0)), 3500);
    return () => clearTimeout(timer);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`}>
            <span className="toast-i" aria-hidden="true">{t.bad ? '!' : '✓'}</span>
            <span className="toast-t">{t.text}</span>
            <button className="toast-x" aria-label="Dismiss" onClick={() => setItems((a) => a.filter((x) => x.id !== t.id))}>×</button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Runs an action, shows success or the API's own error message. Returns true if it worked. */
export function useAct() {
  const toast = useToast();
  return useCallback(async (fn: () => Promise<unknown>, ok?: string): Promise<boolean> => {
    try { await fn(); if (ok) toast(ok); return true; } catch (e) { toast(errorText(e), true); return false; }
  }, [toast]);
}

// ---------- dialogs ----------
/** Open dialogs, oldest first. Only the one on top answers Escape. */
const stack: symbol[] = [];
const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const typed = useRef(false); // something was entered: do not throw it away by accident
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  const leave = useCallback(() => { if (!typed.current || window.confirm('Close without saving what you entered?')) close.current(); }, []);
  useEffect(() => {
    const me = Symbol('dialog');
    stack.push(me);
    const before = document.activeElement as HTMLElement | null;
    const body = box.current?.querySelector<HTMLElement>('.modal-body');
    if (!box.current?.contains(document.activeElement)) (body?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current)?.focus();
    const key = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === 'Escape') { e.preventDefault(); leave(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      // Keep the keyboard inside the dialog.
      const all = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (all.length === 0) return;
      const first = all[0];
      const last = all[all.length - 1];
      const inside = box.current.contains(document.activeElement);
      if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); stack.splice(stack.indexOf(me), 1); before?.focus?.(); };
  }, [leave]);
  // A refused save may put its message out of sight in a long dialog: bring the first one into view.
  useEffect(() => {
    const body = box.current?.querySelector('.modal-body');
    if (!body) return undefined;
    const seen = new MutationObserver((changes) => {
      const added = changes.some((c) => [...c.addedNodes].some((n) => n instanceof Element && (n.matches('.error') || n.querySelector('.error'))));
      if (added) body.querySelector('.error')?.scrollIntoView({ block: 'center' });
    });
    seen.observe(body, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, []);
  const note = (e: { target: EventTarget }) => {
    const t = e.target as HTMLElement;
    // Only typing in this dialog's own form counts, not a search box or a dialog opened above it.
    if (t.closest('.modal') === box.current && t.closest('form')) typed.current = true;
  };
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !typed.current) close.current(); }}>
      <div ref={box} tabIndex={-1} className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onChangeCapture={note}>
        <div className="modal-head"><h2 className="card-title">{tr(title)}</h2><button type="button" className="x" aria-label="Close" onClick={leave}>×</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Confirm({ title, text, action, onDone, onClose, danger, done }: { done?: string; title: string; text: string; action: () => Promise<unknown>; onDone: () => void; onClose: () => void; danger?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={title} onClose={onClose}>
      <p>{text}</p>
      {err && <div className="error" role="alert">{err}</div>}
      <div className="form-actions">
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind={danger ? 'danger' : 'primary'} disabled={busy} onClick={async () => { setBusy(true); try { await action(); if (done) toast(tr(done)); onDone(); } catch (e) { setErr(errorText(e)); setBusy(false); } }}>Confirm</Btn>
      </div>
    </Modal>
  );
}

/** The same page bar under every long list: how many there are, numbered pages, previous and next. It stays at the foot of the window while the list is scrolled. */
export function Pager({ offset, page, total, onChange }: { offset: number; page: number; total: number; onChange: (offset: number) => void }) {
  if (total <= 0) return null;
  const pages = Math.max(1, Math.ceil(total / page));
  const current = Math.floor(offset / page) + 1;
  // 1 … 4 5 [6] 7 8 … 20: the first, the last and the ones around the open page.
  const shown = [...new Set([1, 2, current - 1, current, current + 1, pages - 1, pages].filter((n) => n >= 1 && n <= pages))].sort((x, y) => x - y);
  const items: (number | 'gap')[] = [];
  shown.forEach((n, i) => { if (i > 0 && n - shown[i - 1]! > 1) items.push('gap'); items.push(n); });
  return (
    <nav className="pager" aria-label={tr('Pages')}>
      <span className="sub">{offset + 1}–{Math.min(offset + page, total)} {tr('of')} {total}</span>
      <span className="pager-pages">
        <Btn small disabled={current === 1} onClick={() => onChange(Math.max(0, offset - page))}>‹ {tr('Previous')}</Btn>
        {items.map((n, i) => n === 'gap'
          ? <span key={`g${i}`} className="sub" aria-hidden="true">…</span>
          : <button key={n} type="button" className={`pg${n === current ? ' on' : ''}`} aria-current={n === current ? 'page' : undefined} onClick={() => onChange((n - 1) * page)}>{n}</button>)}
        <Btn small disabled={current === pages} onClick={() => onChange(offset + page)}>{tr('Next')} ›</Btn>
      </span>
    </nav>
  );
}

/** Puts an open "More" menu over the page, so a table or card around it neither cuts it off nor has to scroll for it. */
function placeMenu(box: HTMLDetailsElement) {
  const list = box.querySelector<HTMLElement>('.more-list');
  const r = box.querySelector('summary')?.getBoundingClientRect();
  if (!box.open || !list || !r) return;
  list.style.position = 'fixed';
  const below = r.bottom + 4 + list.offsetHeight <= window.innerHeight - 8;
  list.style.top = `${below ? r.bottom + 4 : Math.max(8, r.top - 4 - list.offsetHeight)}px`;
  list.style.left = `${Math.max(8, r.right - list.offsetWidth)}px`;
  list.style.right = 'auto';
  // It does not move with the page, so scrolling closes it.
  window.addEventListener('scroll', () => { box.open = false; }, { capture: true, once: true });
}

/** The less used buttons of a row, behind one "More" button. Items that do not apply are left out by passing false. */
export function More({ items, dots }: { items: (false | null | undefined | { label: string; onClick: () => void; danger?: boolean })[]; dots?: boolean }) {
  const shown = items.filter((i): i is { label: string; onClick: () => void; danger?: boolean } => !!i);
  if (!shown.length) return null;
  return (
    <details className="more" onToggle={(e) => placeMenu(e.currentTarget)} onClick={(e) => e.stopPropagation()} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.open = false; }}>
      <summary className={dots ? 'more-dots' : 'btn2 plain small'} aria-haspopup="menu" aria-label={dots ? tr('Actions') : undefined}>{dots ? '···' : `${tr('More')} ▾`}</summary>
      <div className="more-list" role="menu">
        {shown.map((i) => <button key={i.label} role="menuitem" type="button" className={i.danger ? 'danger' : undefined} onClick={(e) => { (e.currentTarget.closest('details') as HTMLDetailsElement).open = false; i.onClick(); }}>{tr(i.label)}</button>)}
      </div>
    </details>
  );
}

/** Cuts a list the browser already holds into pages, with the same page bar as the lists the server pages. */
export function Paged<T>({ rows, size = 25, children }: { rows: T[]; size?: number; children: (shown: T[]) => ReactNode }) {
  const [offset, setOffset] = useState(0);
  const start = offset >= rows.length ? 0 : offset;
  return <>{children(rows.slice(start, start + size))}<Pager offset={start} page={size} total={rows.length} onChange={setOffset} /></>;
}

/** A person's first letter in a coloured circle, in front of their name. */
export const Avatar = ({ name }: { name: string }) => <span className="avatar" aria-hidden="true">{(name.trim()[0] ?? '?').toUpperCase()}</span>;
