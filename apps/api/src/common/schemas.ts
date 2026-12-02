// Field rules shared by every request schema, so each rule is written once.
import { z } from 'zod';
import { LIMITS } from '../config/constants.ts';

/**
 * A moment in time. It must say which time zone it means: "2026-12-01T16:00:00+04:00" or "...Z".
 * A time with no zone ("2026-12-01T16:00:00") is refused, because the server would otherwise read it in its own zone,
 * and the same request would then mean a different hour on a different server.
 */
const WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
/** A whole day (2026-12-01) or a moment with its time zone. */
export const isoDayOrTime = z.string().refine((s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) || WITH_ZONE.test(s)) && !Number.isNaN(Date.parse(s)), 'must be a date such as 2026-12-01, or a date-time with its time zone');
export const isoTime = z.string().refine((s) => WITH_ZONE.test(s) && !Number.isNaN(Date.parse(s)), 'must be a date-time with its time zone, such as 2026-12-01T16:00:00+04:00');

// ---------- passwords ----------
// The most used passwords and keyboard patterns. A password that is one of these, or one of these with digits or symbols added, is refused.
const COMMON = new Set([
  'password', 'passw0rd', 'letmein', 'welcome', 'admin', 'administrator', 'qwerty', 'qwertyuiop', 'qwertyui', 'asdfghjkl', 'zxcvbnm', 'iloveyou', 'monkey', 'dragon', 'football', 'baseball',
  'master', 'sunshine', 'princess', 'shadow', 'superman', 'trustno', 'login', 'abc', 'abcdef', 'abcdefgh', 'changeme', 'default', 'secret', 'whatever', 'freedom', 'batman', 'starwars',
  'hello', 'welcome', 'access', 'flower', 'summer', 'winter', 'spring', 'autumn', 'horse', 'horses', 'riding', 'equestrian', 'stable', 'stables', 'trot', 'canter', 'gallop', 'club',
  'test', 'testing', 'tester', 'user', 'guest', 'owner', 'manager', 'reception', 'coach', 'staff', 'office', 'dubai', 'emirates', 'uae', 'ajman', 'sharjah', 'abudhabi',
  '1q2w3e4r5t', '1qaz2wsx', 'zaq12wsx', 'passwordpassword',
]);
const lettersOnly = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
/** Straight runs on the number row, the alphabet and the keyboard rows, forwards and backwards: 1234567890, 0987654321, abcdefghijkl, qwertyuiop. */
const RUNS = ['01234567890123456789', '09876543210987654321', 'abcdefghijklmnopqrstuvwxyz', 'zyxwvutsrqponmlkjihgfedcba', 'qwertyuiop', 'poiuytrewq', 'asdfghjkl', 'lkjhgfdsa', 'zxcvbnm', 'mnbvcxz'];
const isRun = (s: string) => s.length >= 6 && RUNS.some((r) => r.includes(s));
/** True for a password that is too easy to guess, whatever its length. Exported for the tests. */
export function tooEasy(password: string): boolean {
  const p = password.toLowerCase();
  if (new Set(p).size < 5) return true; // aaaaaaaaaaaa, 1212121212
  if (/^(.{1,4})\1{2,}$/.test(p)) return true; // abcabcabcabc
  if (isRun(p)) return true;
  if (COMMON.has(p)) return true;
  const base = lettersOnly(p);
  // "password1234", "Welcome-2026!": a common word with digits and symbols around it.
  return base.length >= 4 && COMMON.has(base) && p.length - base.length <= 8;
}
export const newPassword = z
  .string()
  .min(LIMITS.newPasswordMin, `must be at least ${LIMITS.newPasswordMin} characters`)
  .max(LIMITS.newPasswordMax)
  .refine((p) => !tooEasy(p), 'is too easy to guess: choose something less common');
