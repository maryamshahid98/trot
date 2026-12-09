import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Appearance } from 'react-native';
import { applyScheme, readPref, savePref } from './theme';
import type { Scheme, ThemePref } from './theme';

interface ThemeState { pref: ThemePref; scheme: Scheme; setPref: (p: ThemePref) => void }
const Ctx = createContext<ThemeState | null>(null);
export const useTheme = (): ThemeState => { const v = useContext(Ctx); if (!v) throw new Error('useTheme outside ThemeProvider'); return v; };

/** Light, dark, or follow the phone. The choice is kept on the phone. Whoever uses `scheme` as a key is drawn again when it changes. */
export function ThemeProvider({ children }: { children: (scheme: Scheme) => ReactNode }) {
  const [pref, setPrefState] = useState<ThemePref>(readPref);
  const [phone, setPhone] = useState<Scheme>(() => (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light'));
  useEffect(() => { const sub = Appearance.addChangeListener(({ colorScheme }) => setPhone(colorScheme === 'dark' ? 'dark' : 'light')); return () => sub.remove(); }, []);
  const scheme: Scheme = pref === 'system' ? phone : pref;
  // The palette must be the right one before anything below is drawn.
  applyScheme(scheme);
  const setPref = useCallback((p: ThemePref) => { void savePref(p); setPrefState(p); }, []);
  const value = useMemo(() => ({ pref, scheme, setPref }), [pref, scheme, setPref]);
  return <Ctx.Provider value={value}>{children(scheme)}</Ctx.Provider>;
}
