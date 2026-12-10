import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { get, hasSavedSession, login as apiLogin, loginWithCode, logout as apiLogout, refreshSession, setSignedOutHandler } from './api';
import { clearCache } from './useQuery';
import type { SessionUser } from './api';
import { APP_ROLES } from './config';
import type { AppRole } from './config';
import { setZone } from './format';

export interface Branch { id: string; name: string; timeZone: string; currency: string }
/** Someone whose role this app has no screens for (owners and managers use the website). */
export class WrongAppError extends Error { constructor() { super('This app is for riders, parents and coaches. Please use the website.'); } }

interface AuthState {
  user: SessionUser | null; role: AppRole | null; ready: boolean; branches: Branch[]; branch: Branch | null; setBranchId: (id: string) => void;
  /** Resolves to a token when a code is needed too, or null when the person is in. */
  signIn: (identifier: string, password: string) => Promise<string | null>;
  signInWithCode: (mfaToken: string, entry: { code?: string; recoveryCode?: string }) => Promise<void>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);
export const useAuth = (): AuthState => { const v = useContext(Ctx); if (!v) throw new Error('useAuth outside AuthProvider'); return v; };
const roleOf = (u: SessionUser): AppRole | null => (APP_ROLES as readonly string[]).includes(u.role) && (!u.actsAs || u.actsAs === u.role) ? (u.role as AppRole) : null;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranchId] = useState<string | null>(null);

  const open = useCallback(async (basic: SessionUser) => {
    const me = await get<SessionUser>('/auth/me').catch(() => basic);
    if (!roleOf(me)) { await apiLogout(); throw new WrongAppError(); }
    const list = (await get<{ branches: Branch[] }>('/branches')).branches;
    setBranches(list);
    setBranchId(list.find((b) => me.branchIds.includes(b.id))?.id ?? list[0]?.id ?? null);
    setUser(me);
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => { setUser(null); setBranches([]); setBranchId(null); });
    (async () => {
      if ((await hasSavedSession()) && (await refreshSession())) {
        try { await open(await get<SessionUser>('/auth/me')); } catch { /* shows the sign-in screen */ }
      }
      setReady(true);
    })();
  }, [open]);

  const signIn = useCallback(async (identifier: string, password: string) => {
    clearCache();
    const r = await apiLogin(identifier, password);
    if ('mfaToken' in r) return r.mfaToken;
    await open(r.user);
    return null;
  }, [open]);
  const signInWithCode = useCallback(async (mfaToken: string, entry: { code?: string; recoveryCode?: string }) => {
    clearCache();
    const r = await loginWithCode(mfaToken, entry);
    if ('user' in r) await open(r.user);
  }, [open]);
  const signOut = useCallback(async () => { clearCache(); await apiLogout(); setUser(null); setBranches([]); setBranchId(null); }, []);

  const branch = branches.find((b) => b.id === branchId) ?? null;
  if (branch) setZone(branch.timeZone);
  const value = useMemo<AuthState>(() => ({ user, role: user ? roleOf(user) : null, ready, branches, branch, setBranchId, signIn, signInWithCode, signOut }), [user, ready, branches, branch, signIn, signInWithCode, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
