import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { errorText, get } from './api';

export interface Query<T> { data: T | null; error: string | null; loading: boolean; reload: () => void; /** When the data last arrived (ms), so "in 3 h" is worked out from then, not from when the screen first opened. */ at: number }
/** The last answer for each path, so a screen that is drawn again (for example after changing light/dark) shows it at once. */
const cache = new Map<string, { data: unknown; at: number }>();
/** Forget everything: another person must never see what was loaded before. */
export const clearCache = () => cache.clear();

/** Loads a path when it is given (null waits). Reload runs it again. */
export function useQuery<T>(path: string | null): Query<T> {
  const [kept] = useState(() => (path ? cache.get(path) : undefined));
  const [data, setData] = useState<T | null>((kept?.data as T | undefined) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path && !kept);
  const quiet = useRef(!!kept); // the first fetch after showing a kept answer runs without a spinner
  const [tick, setTick] = useState(0);
  const [at, setAt] = useState(kept?.at ?? 0);
  // A tab that was left and is opened again shows fresh data (a booking made elsewhere appears).
  const focused = useIsFocused();
  const wasFocused = useRef(focused);
  useEffect(() => { if (focused && !wasFocused.current) setTick((n) => n + 1); wasFocused.current = focused; }, [focused]);
  useEffect(() => {
    if (!path) { setData(null); setLoading(false); return; }
    let live = true;
    if (!quiet.current) setLoading(true);
    quiet.current = false;
    setError(null);
    get<T>(path).then((d) => { if (live) { const when = Date.now(); cache.set(path, { data: d, at: when }); setData(d); setAt(when); setLoading(false); } }, (e: unknown) => { if (live) { setError(errorText(e)); setLoading(false); } });
    return () => { live = false; };
  }, [path, tick]);
  return { data, error, loading, at, reload: useCallback(() => setTick((n) => n + 1), []) };
}
export const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return p.length ? `?${p.join('&')}` : '';
};
