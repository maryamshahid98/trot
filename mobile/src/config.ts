/** Where the Saddlio API lives. Set EXPO_PUBLIC_API_URL (see .env.example); on a real phone "localhost" is the phone itself. */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:3000';
/** Anything but "web" makes the API return the refresh token in the body instead of a cookie. */
export const CLIENT_HEADER = { name: 'X-Saddlio-Client', value: 'mobile' } as const;
export const APP_ROLES = ['customer', 'coach'] as const;
export type AppRole = (typeof APP_ROLES)[number];
/** The name people see. Also set "name" in app.json when it is decided. */
export const APP_NAME = 'Saddlio';
/** Turn on when the Arabic text (ar-phrases.ts) is ready: shows the language button and allows right-to-left. */
export const ARABIC_ENABLED = false;
