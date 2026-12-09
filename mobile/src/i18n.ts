import { I18nManager } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Updates from 'expo-updates';
import { AR_PHRASES } from './ar-phrases';
import { ARABIC_ENABLED } from './config';

export const LOCALE = { EN: 'en', AR: 'ar' } as const;
const KEY = 'saddlio.locale';
const stored = (() => { try { return SecureStore.getItem(KEY); } catch { return null; } })();
/** Read once at start. Switching restarts the app, so every screen is drawn again in the new language. */
export const locale: string = ARABIC_ENABLED && stored === LOCALE.AR ? LOCALE.AR : LOCALE.EN;
export const isRtl = locale === LOCALE.AR;
/** Intl locale for dates and numbers. */
export const intlLocale = isRtl ? 'ar-AE' : 'en-GB';

// The layout direction follows the language. A change in direction only takes hold after a restart.
I18nManager.allowRTL(ARABIC_ENABLED);
if (I18nManager.isRTL !== isRtl) I18nManager.forceRTL(isRtl);

/** A fixed phrase in the chosen language; a phrase with no translation stays as written. */
export const tr = (phrase: string): string => {
  if (!isRtl) return phrase;
  const required = phrase.endsWith(' *');
  const core = required ? phrase.slice(0, -2) : phrase;
  return (AR_PHRASES[core] ?? core) + (required ? ' *' : '');
};

export async function switchLocale() {
  await SecureStore.setItemAsync(KEY, isRtl ? LOCALE.EN : LOCALE.AR);
  I18nManager.forceRTL(!isRtl);
  await Updates.reloadAsync();
}
