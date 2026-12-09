import * as SecureStore from 'expo-secure-store';
import { API_URL, CLIENT_HEADER, isLocalServer } from './config';

export interface Problem { field: string; message: string }
export class ApiError extends Error {
  constructor(public status: number, message: string, public problems: Problem[] = []) { super(message); }
}
export interface SessionUser { id: string; role: string; title?: string; actsAs?: string; fullName: string | null; branchIds: string[]; mfaEnabled?: boolean; mfaEnrollmentRequired?: boolean }
interface LoginResult { accessToken: string; refreshToken?: string; user: SessionUser; mfaRequired?: boolean; mfaToken?: string }
export type LoginOutcome = { user: SessionUser } | { mfaToken: string };

const REFRESH_KEY = 'saddlio.refresh';
let accessToken: string | null = null;
let onSignedOut: () => void = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };

const saveRefresh = (t?: string) => (t ? SecureStore.setItemAsync(REFRESH_KEY, t) : Promise.resolve());
export const hasSavedSession = async () => !!(await SecureStore.getItemAsync(REFRESH_KEY));

async function raw(method: string, path: string, body?: unknown, token: string | null = accessToken): Promise<Response> {
  const headers: Record<string, string> = { [CLIENT_HEADER.name]: CLIENT_HEADER.value, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function toError(res: Response): Promise<ApiError> {
  let data: { message?: string; problems?: Problem[] } = {};
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  return new ApiError(res.status, data.message ?? res.statusText, data.problems ?? []);
}

/** One refresh at a time. The server rotates the refresh token, so the new one is saved each time. */
let refreshing: Promise<boolean> | null = null;
export function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const saved = await SecureStore.getItemAsync(REFRESH_KEY);
      if (!saved) return false;
      const res = await raw('POST', '/auth/refresh', { refreshToken: saved }, null);
      if (!res.ok) { if (res.status === 401) await SecureStore.deleteItemAsync(REFRESH_KEY); return false; }
      const d = (await res.json()) as { accessToken: string; refreshToken?: string };
      accessToken = d.accessToken;
      await saveRefresh(d.refreshToken);
      return true;
    } catch { return false; }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  // A released app never sends a password or a token over plain http (only a development build may talk to a local server).
  if (!__DEV__ && !isLocalServer && !API_URL.startsWith('https://')) throw new ApiError(0, 'This app is not set up with a secure address. Please contact the club.', []);
  let res = await raw(method, path, body);
  if (res.status === 401 && accessToken && (await refreshSession())) res = await raw(method, path, body);
  if (res.status === 401 && accessToken) { accessToken = null; onSignedOut(); }
  if (!res.ok) throw await toError(res);
  return (res.status === 204 ? undefined : await res.json()) as T;
}
export const get = <T,>(path: string) => api<T>('GET', path);
export const post = <T,>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});

async function finish(res: Response): Promise<LoginOutcome> {
  if (!res.ok) throw await toError(res);
  const d = (await res.json()) as LoginResult;
  if (d.mfaRequired && d.mfaToken) return { mfaToken: d.mfaToken };
  accessToken = d.accessToken;
  await saveRefresh(d.refreshToken);
  return { user: d.user };
}
export const login = async (identifier: string, password: string) => finish(await raw('POST', '/auth/login', { identifier, password }, null));
export const loginWithCode = async (mfaToken: string, entry: { code?: string; recoveryCode?: string }) => finish(await raw('POST', '/auth/mfa/verify', { mfaToken, ...entry }, null));

export async function logout(): Promise<void> {
  const saved = await SecureStore.getItemAsync(REFRESH_KEY);
  accessToken = null;
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  if (saved) { try { await raw('POST', '/auth/logout', { refreshToken: saved }, null); } catch { /* signed out here either way */ } }
}

export const errorText = (e: unknown): string => {
  if (e instanceof ApiError) return e.problems[0]?.message ?? e.message;
  if (e instanceof TypeError) return 'Cannot reach the club. Check your internet connection.';
  return e instanceof Error ? e.message : 'Something went wrong.';
};
