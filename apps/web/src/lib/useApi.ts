import { useCallback, useEffect, useState } from 'react';
import { ApiError, get } from '../api/client';

export interface Query<T> { data: T | null; error: string | null; loading: boolean; reload: () => void }

/** Loads a path whenever it changes. Pass null to wait (for example until a branch is chosen). */
export function useQuery<T>(path: string | null): Query<T> {
  const [tick, setTick] = useState(0);
  // The latest answer, and which request it answers. While a newer request is running the older data stays on screen.
  const [result, setResult] = useState<{ key: string; data: T | null; error: string | null } | null>(null);
  const key = path === null ? null : `${path}#${tick}`;
  useEffect(() => {
    if (key === null || path === null) return;
    let current = true; // a slower, older request must not overwrite a newer one
    get<T>(path)
      .then((data) => { if (current) setResult({ key, data, error: null }); })
      .catch((e: unknown) => { if (current) setResult((r) => ({ key, data: r?.data ?? null, error: e instanceof ApiError ? e.message : 'Cannot reach the server.' })); });
    return () => { current = false; };
  }, [key, path]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const answered = key !== null && result?.key === key;
  return {
    data: key === null ? null : (result?.data ?? null),
    error: answered ? result.error : null,
    loading: key !== null && !answered,
    reload,
  };
}

export const qs = (params: Record<string, string | number | boolean | null | undefined>): string => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
};

/** The names the screens use, where the server's own name for a field would read oddly. */
const NAMES: Record<string, string> = {
  fullName: 'Name', dateOfBirth: 'Date of birth', weightKg: 'Weight (kg)', level: 'Skill Level', phone: 'Mobile Number', email: 'Email',
  identifier: 'Email', branchIds: 'Branch', coachIds: 'Coach', arenaIds: 'Arena', priceMinor: 'Price',
};
const words = (f: string) => {
  const w = f.replace(/Minor$/, '').replace(/Id$/, '').replace(/([A-Z])/g, ' $1').toLowerCase().trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
};
/** "children.0.fullName" -> "Child 1 name". */
const fieldName = (path: string) => {
  const parts = path.split('.');
  const last = parts.pop()!;
  const name = NAMES[last] ?? words(last);
  let who = '';
  for (const [n, p] of parts.entries()) {
    if (/^[0-9]+$/.test(p)) continue;
    const at = Number(parts[n + 1]);
    who += `${p === 'children' ? `Child ${at + 1}` : p === 'parentRides' ? 'Parent' : words(p)} `;
  }
  return who ? who + name.toLowerCase() : name;
};
const full = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** One field problem as a whole sentence: "is required" -> "Email is required." */
export function fieldMessage(field: string, message: string, label?: string): string {
  // Already a sentence of its own, or an instruction such as "give a phone number or an email".
  if (/^[A-Z]/.test(message)) return full(message);
  if (/^(give|add|choose|name|say|keep|a |an )/.test(message)) return full(message.charAt(0).toUpperCase() + message.slice(1));
  return full(`${label ?? fieldName(field)} ${message}`);
}

export const errorText = (e: unknown): string => {
  if (e instanceof ApiError) {
    // Each thing is said once: a problem that only repeats the headline, or another problem, is dropped.
    const said = e.problems.filter((p) => p.message && p.message !== e.message).map((p) => (p.field ? fieldMessage(p.field, p.message) : full(p.message)));
    const lines = [...new Set(said)].filter((m) => !e.message.includes(m));
    if (e.message === 'The request is not valid.' && lines.length) return lines.join(' ');
    return [e.message, ...lines].join(' ');
  }
  return e instanceof Error && e.message ? e.message : 'Cannot reach the server.';
};
