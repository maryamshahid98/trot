import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { get, login as apiLogin, loginWithCode, loginWithGoogle, logout as apiLogout, refreshSession, setSignedOutHandler } from '../api/client';
import type { SessionUser } from '../api/client';
import { IDLE_MINUTES, ROLE, STAFF_ROLES, STORAGE } from '../constants';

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
const readMe = () => get<SessionUser>('/auth/me');
/**
 * The branches, asked for at the same time as the person's own details. A failure is handed back, not thrown: someone who
 * must still set up two-step sign-in is refused this list, and that is expected.
 */
const readBranches = () => get<{ branches: Branch[] }>('/branches').then(
  (r) => ({ list: r.branches, error: null }),
  (error: unknown) => ({ list: null, error }),
);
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

  const showBranches = useCallback((u: SessionUser, list: Branch[]) => {
    setBranches(list);
    const saved = localStorage.getItem(STORAGE.BRANCH);
    setBranch(list.find((b) => b.id === saved)?.id ?? list.find((b) => u.branchIds.includes(b.id))?.id ?? list[0]?.id ?? null);
  }, []);

  /** Shows who is signed in, what they may do and their branches. Answers with the error if the branches they should have could not be read. */
  const open = useCallback((u: SessionUser, can: Set<string> | null, club: Awaited<ReturnType<typeof readBranches>>): unknown => {
    setAllowed(can);
    setUser(u);
    if (u.mfaEnrollmentRequired) return null;
    if (club.list) showBranches(u, club.list);
    return club.error;
  }, [showBranches]);

  useEffect(() => {
    setSignedOutHandler(() => { setUser(null); setBranches([]); setBranch(null); });
    (async () => {
      // If the browser still has a valid cookie, the person is signed in again without typing.
      if (await refreshSession()) {
        const [me, can, club] = await Promise.all([readMe().catch(() => null), readPermissions(), readBranches()]);
        const u = asScreens(me);
        if (u && allowedIn(u)) open(u, can, club);
      }
      setReady(true);
    })();
  }, [open]);

  /** Someone is signed in. If the club requires two-step sign-in and it is not set up, there are no branches yet (the API refuses them). */
  const enter = useCallback(async (basic: SessionUser) => {
    if (!allowedIn(basic)) { await apiLogout(); throw new NotStaffError(); }
    // The sign-in answer does not say whether two-step sign-in is on, so the person's details are read again.
    const [me, can, club] = await Promise.all([readMe().catch(() => basic), readPermissions(), readBranches()]);
    const error = open(asScreens(me)!, can, club);
    if (error) throw error;
  }, [open]);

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
    const [me, can, club] = await Promise.all([readMe(), readPermissions(), readBranches()]);
    open(asScreens(me)!, can, club);
  }, [open]);

  const signOut = useCallback(async () => { await apiLogout(); setUser(null); setBranches([]); setBranch(null); }, []);
  // Signs the person out after IDLE_MINUTES without a click, key press, touch or scroll in any open tab. The time is shared through
  // localStorage, so working in one tab keeps the others signed in. Nothing here runs while nobody is signed in.
  const signedIn = user !== null;
  useEffect(() => {
    if (!signedIn) return;
    const mark = () => localStorage.setItem(STORAGE.ACTIVITY, String(Date.now()));
    mark();
    let last = 0;
    const onActivity = () => { const now = Date.now(); if (now - last > 10_000) { last = now; mark(); } };
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;
    for (const e of events) window.addEventListener(e, onActivity, { passive: true, capture: true });
    const check = window.setInterval(() => {
      const seen = Number(localStorage.getItem(STORAGE.ACTIVITY)) || Date.now();
      if (Date.now() - seen >= IDLE_MINUTES * 60_000) {
        sessionStorage.setItem(STORAGE.IDLE_NOTICE, '1');
        void apiLogout().then(() => { setUser(null); setBranches([]); setBranch(null); });
      }
    }, 15_000);
    return () => { for (const e of events) window.removeEventListener(e, onActivity, { capture: true }); window.clearInterval(check); };
  }, [signedIn]);

  const setBranchId = useCallback((id: string) => { localStorage.setItem(STORAGE.BRANCH, id); setBranch(id); }, []);

  const value = useMemo(() => ({ user, ready, branches, branchId, setBranchId, signIn, signInWithGoogle, signInWithCode, refreshUser, signOut, can }), [user, ready, branches, branchId, setBranchId, signIn, signInWithGoogle, signInWithCode, refreshUser, signOut, can]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
