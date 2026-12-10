import { Appearance } from 'react-native';
import * as SecureStore from 'expo-secure-store';

type Palette = {
  bg: string; ink: string; card: string; muted: string; line: string; field: string; fieldLine: string; accent: string; accentInk: string; primary: string; onPrimary: string; rail: string; alt: string; link: string; accentText: string;
  pillOn: string; pillOnInk: string; pillOnSub: string; danger: string; goodBg: string; goodFg: string; warnBg: string; warnFg: string; badBg: string; badFg: string;
  onBg: string; onBgSub: string; sheet: string; glass: string; glassEdge: string; glassTint: 'light' | 'dark'; heroA: string; heroB: string; bgA: string; bgB: string; orb: string; orb2: string; shadow: string;
};
/** The web's two themes (apps/web/src/theme.css and design.css). `color` always holds the palette in use. */
const LIGHT: Palette = {
  bg: '#F6F1E7', sheet: '#F6F1E7', onBg: '#1B1A17', onBgSub: '#5E5A50',
  ink: '#1B1A17', card: '#FFFFFF', muted: '#5E5A50', line: '#E6DECC', field: '#F6F1E7', fieldLine: '#CFC6B2',
  accent: '#D2693A', accentInk: '#201005', accentText: '#B4501F', primary: '#1F5C45', onPrimary: '#FFFFFF', rail: '#14241D', alt: '#F1EADB', link: '#1F5C45',
  pillOn: '#14241D', pillOnInk: '#FFFFFF', pillOnSub: '#C9D3CD',
  danger: '#C62828', goodBg: '#E1F0E6', goodFg: '#1F5C45', warnBg: '#FBE4D8', warnFg: '#8A2E14', badBg: '#FFD9D1', badFg: '#8A1C10',
  glass: 'rgba(255,255,255,0.55)', glassEdge: 'rgba(255,255,255,0.95)', glassTint: 'light', heroA: '#14241D', heroB: '#1F5C45', bgA: '#F6F1E7', bgB: '#F6F1E7', orb: 'rgba(210,105,58,0.20)', orb2: 'rgba(31,122,79,0.16)', shadow: '#3B2A14',
};
const DARK: Palette = {
  bg: '#111714', sheet: '#111714', onBg: '#F3EFE6', onBgSub: '#A9B3AC',
  ink: '#F3EFE6', card: '#18211C', muted: '#A9B3AC', line: '#2A352F', field: '#0F1411', fieldLine: '#3B4640',
  accent: '#E58455', accentInk: '#201005', accentText: '#E58455', primary: '#2A8260', onPrimary: '#FFFFFF', rail: '#1E2B24', alt: '#222E27', link: '#7FD1AA',
  pillOn: '#F3EFE6', pillOnInk: '#111714', pillOnSub: '#3B433E',
  danger: '#FF8A80', goodBg: '#16301F', goodFg: '#8FD9A8', warnBg: '#3A1E12', warnFg: '#F0A27C', badBg: '#4A1B12', badFg: '#FFB4AA',
  glass: 'rgba(24,33,28,0.50)', glassEdge: 'rgba(255,255,255,0.09)', glassTint: 'dark', heroA: '#1B3A2F', heroB: '#2A8260', bgA: '#111714', bgB: '#111714', orb: 'rgba(210,105,58,0.26)', orb2: 'rgba(42,130,96,0.34)', shadow: '#000000',
};
export type Scheme = 'light' | 'dark';
export type ThemePref = Scheme | 'system';

/** The palette in use. It is changed in place by applyScheme, and the screens are drawn again afterwards. */
export const color: Palette = { ...LIGHT };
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
export const radius = { sm: 8, md: 12, lg: 16, card: 28, pill: 999 };
/** Room kept under every screen for the floating bar. */
export const BAR_SPACE = 124;
/** Every scrolling screen: even side room, and on a tablet a centred column instead of a stretched one. */
export const PAGE = { padding: 20, gap: 20, paddingBottom: BAR_SPACE, width: '100%', maxWidth: 640, alignSelf: 'center' } as const;
/** A soft, wide shadow: cards look lifted, not outlined. */
export const lift = (strength = 1) => ({ shadowColor: color.shadow, shadowOpacity: 0.06 * strength, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, elevation: 2 * strength });
/** Fraunces for headings and main buttons, Inter for everything else, as on the web. Loaded in App.tsx. */
export const font = {
  body: 'Inter_400Regular', medium: 'Inter_500Medium', semi: 'Inter_600SemiBold',
  display: 'Fraunces_700Bold', displayBold: 'Fraunces_800ExtraBold', displayMid: 'Fraunces_600SemiBold',
};
