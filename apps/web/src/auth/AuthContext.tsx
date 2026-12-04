import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { get, login as apiLogin, loginWithCode, loginWithGoogle, logout as apiLogout, restoreSession, setSignedOutHandler } from '../api/client';
import type { SessionUser } from '../api/client';
import { ROLE, STAFF_ROLES, STORAGE } from '../constants';

export interface Branch { id: string; name: string; timeZone: string; currency: string; active: boolean; address?: string | null; location?: string | null; opensAt?: string | null; closesAt?: string | null; holidays?: string[] }
/** Screens are built from the base role; the account's own role is kept as "title". */
function asScreens(u: SessionUser | null): SessionUser | null {
  if (!u || !u.actsAs || u.actsAs === u.role) return u;
  return { ...u, title: u.role, role: u.actsAs };
}

interface AuthState {
  user: SessionUser | null; ready: boolean; branches: Branch[]; branchId: string | null;
  setBranchId: (id: string) => void; signOut: () => Promise<void>;
  /** Checks the password. Resolves to the token for the second step when a code is also needed, or to null when the person is in. */
  signIn: (identifier: string, password: string) => Promise<string | null>;
  /** A customer signing in with Google. Answers like signIn. */
  signInWithGoogle: (credential: string, branchId?: string) => Promise<string | null>;
  /** The second step of signing in. */
  signInWithCode: (mfaToken: string, entry: { code?: string; recoveryCode?: string }) => Promise<void>;
  /** May this person ask for it, e.g. can('POST /riders')? Screens show only what the server will accept. */
  can: (request: string) => boolean;
  /** Reads who is signed in again (for example after two-step sign-in was set up) and opens the rest of the portal. */
  refreshUser: () => Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);
export const useAuth = (): AuthState => {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used inside AuthProvider');
  return v;
};
/** The server's list of what this person may do. If it cannot be read, nothing is hidden: the server still checks. */
const readPermissions = () => get<{ can: string[] }>('/auth/permissions').then((r) => new Set(r.can)).catch(() => null);
/** An account whose role this website has no screens for. */
export class NotStaffError extends Error {}
/** Staff get the club screens; customers get their own. */
const allowedIn = (u: SessionUser) => u.role === ROLE.CUSTOMER || STAFF_ROLES.includes(u.role);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [allowed, setAllowed] = useState<Set<string> | null>(null);
  const can = useCallback((request: string) => (allowed ? allowed.has(request) : true), [allowed]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchId, setBranch] = useState<string | null>(null);

  const loadBranches = useCallback(async (u: SessionUser) => {
    const { branches: list } = await get<{ branches: Branch[] }>('/branches');
    setBranches(list);
    const saved = localStorage.getItem(STORAGE.BRANCH);
    setBranch(list.find((b) => b.id === saved)?.id ?? list.find((b) => u.branchIds.includes(b.id))?.id ?? list[0]?.id ?? null);
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => { setUser(null); setBranches([]); setBranch(null); });
    (async () => {
      const u = asScreens(await restoreSession());
      if (u && allowedIn(u)) { setAllowed(await readPermissions()); setUser(u); if (!u.mfaEnrollmentRequired) await loadBranches(u).catch(() => {}); }
      setReady(true);
    })();
  }, [loadBranches]);

  /** Someone is signed in. And if the club requires two-step sign-in and it is not set up, the branches are not loaded yet (the API would refuse). */
  const enter = useCallback(async (basic: SessionUser) => {
    if (!allowedIn(basic)) { await apiLogout(); throw new NotStaffError(); }
    const u = asScreens(await get<SessionUser>('/auth/me').catch(() => basic))!; // the sign-in answer does not say whether two-step sign-in is on
    setAllowed(await readPermissions());
    setUser(u);
    if (!u.mfaEnrollmentRequired) await loadBranches(u);
  }, [loadBranches]);

  const signIn = useCallback(async (identifier: string, password: string): Promise<string | null> => {
    const outcome = await apiLogin(identifier, password);
    if ('mfaToken' in outcome) return outcome.mfaToken;
    await enter(outcome.user);
    return null;
  }, [enter]);

  const signInWithGoogle = useCallback(async (credential: string, branchId?: string): Promise<string | null> => {
    const outcome = await loginWithGoogle(credential, branchId);
    if ('mfaToken' in outcome) return outcome.mfaToken;
    await enter(outcome.user);
    return null;
  }, [enter]);

  const signInWithCode = useCallback(async (mfaToken: string, entry: { code?: string; recoveryCode?: string }) => {
    await enter(await loginWithCode(mfaToken, entry));
  }, [enter]);

  const refreshUser = useCallback(async () => {
    const u = asScreens(await get<SessionUser>('/auth/me'))!;
    setAllowed(await readPermissions());
    setUser(u);
    if (!u.mfaEnrollmentRequired) await loadBranches(u).catch(() => {});
  }, [loadBranches]);

  const signOut = useCallback(async () => { await apiLogout(); setUser(null); setBranches([]); setBranch(null); }, []);
  const setBranchId = useCallback((id: string) => { localStorage.setItem(STORAGE.BRANCH, id); setBranch(id); }, []);

  const value = useMemo(() => ({ user, ready, branches, branchId, setBranchId, signIn, signInWithGoogle, signInWithCode, refreshUser, signOut, can }), [user, ready, branches, branchId, setBranchId, signIn, signInWithGoogle, signInWithCode, refreshUser, signOut, can]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
