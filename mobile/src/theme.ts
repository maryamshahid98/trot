import { Appearance } from 'react-native';
import * as SecureStore from 'expo-secure-store';

/** The web's two themes (apps/web/src/theme.css and design.css). `color` always holds the palette in use. */
const LIGHT = {
  bg: '#F6F1E7', ink: '#1B1A17', card: '#FFFFFF', muted: '#5E5A50', line: '#DCD3C0', field: '#F6F1E7', fieldLine: '#8A8473',
  accent: '#D2693A', accentInk: '#201005', primary: '#1F5C45', onPrimary: '#FFFFFF', rail: '#14241D', alt: '#E8DFCC', link: '#1F5C45',
  pillOn: '#14241D', pillOnInk: '#FFFFFF', pillOnSub: '#D9E2DC',
  danger: '#C62828', goodBg: '#E1F0E6', goodFg: '#1F5C45', warnBg: '#FBE4D8', warnFg: '#8A2E14', badBg: '#FFD1C7', badFg: '#8A1C10',
};
const DARK: typeof LIGHT = {
  bg: '#0F1411', ink: '#F3EFE6', card: '#18211C', muted: '#A9B3AC', line: '#2A352F', field: '#0F1411', fieldLine: '#6F7A73',
  accent: '#E58455', accentInk: '#201005', primary: '#2A8260', onPrimary: '#FFFFFF', rail: '#1E2B24', alt: '#141C17', link: '#7FD1AA',
  pillOn: '#F3EFE6', pillOnInk: '#1B1A17', pillOnSub: '#3B433E',
  danger: '#FF8A80', goodBg: '#16301F', goodFg: '#8FD9A8', warnBg: '#3A1E12', warnFg: '#F0A27C', badBg: '#4A1B12', badFg: '#FFB4AA',
};
export type Scheme = 'light' | 'dark';
export type ThemePref = Scheme | 'system';

/** The palette in use. It is changed in place by applyScheme, and the screens are drawn again afterwards. */
export const color: typeof LIGHT = { ...LIGHT };
const listeners: (() => void)[] = [];
/** Styles made once from `color` register here to be made again when the palette changes. */
export const onScheme = (fn: () => void) => { listeners.push(fn); };
let current: Scheme | null = null;
export function applyScheme(s: Scheme) {
  if (s === current) return;
  current = s;
  Object.assign(color, s === 'dark' ? DARK : LIGHT);
  listeners.forEach((fn) => fn());
}

const KEY = 'saddlio.theme';
export const readPref = (): ThemePref => { try { const v = SecureStore.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
export const savePref = (p: ThemePref) => SecureStore.setItemAsync(KEY, p);
export const schemeOf = (p: ThemePref): Scheme => (p === 'system' ? (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light') : p);
applyScheme(schemeOf(readPref()));

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 24 };
export const radius = { sm: 8, md: 10, lg: 14, card: 28, pill: 999 };
/** Fraunces for headings and main buttons, Inter for everything else, as on the web. Loaded in App.tsx. */
export const font = {
  body: 'Inter_400Regular', medium: 'Inter_500Medium', semi: 'Inter_600SemiBold',
  display: 'Fraunces_700Bold', displayBold: 'Fraunces_800ExtraBold', displayMid: 'Fraunces_600SemiBold',
};
