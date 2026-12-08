import { Select } from '../ui/Select';
import { useEffect, useState } from 'react';
import { LoginArt } from '../ui/LoginArt';
import type { FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { NotStaffError, useAuth } from '../auth/AuthContext';
import { PATH, SIGNIN_PHOTO, STORAGE } from '../constants';
import { t, tr } from '../i18n';
import { LanguageButton } from '../ui/LanguageButton';
import { ForgotPassword } from './ForgotPassword';
import { SignUp } from './SignUp';
import type { SignInOptions } from './SignUp';
import { useQuery } from '../lib/useApi';
import { GoogleButton } from '../ui/GoogleButton';
import { Logo } from '../ui/Logo';
import { Icon } from '../ui/Icon';
import { toggleTheme } from '../ui/theme';

const TOO_MANY = 429;
const SUN = 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5';
const EYE = 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z';
const EYE_OFF = 'M3 3l18 18M10.6 6.2A9.8 9.8 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3.2 3.7M6.6 6.8C3.8 8.6 2 12 2 12s4 7 10 7c1.5 0 2.9-.4 4.1-1M9.9 9.9a3 3 0 0 0 4.2 4.2';

export function Login() {
  const { user, signIn, signInWithGoogle, signInWithCode } = useAuth();
  const options = useQuery<SignInOptions>('/auth/options');
  const [signingUp, setSigningUp] = useState(false);
  // Google's token, held while a new customer of a club with several branches chooses one.
  const [needsBranch, setNeedsBranch] = useState<string | null>(null);
  // Set when the password was right and a code from the authenticator app is still needed.
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shown once when the portal signed the person out for being idle.
  const [idleNotice] = useState(() => sessionStorage.getItem(STORAGE.IDLE_NOTICE) === '1');
  useEffect(() => { sessionStorage.removeItem(STORAGE.IDLE_NOTICE); }, []);
  const [busy, setBusy] = useState(false);
  const [hasPhoto, setHasPhoto] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    const img = new Image();
    img.onload = () => setHasPhoto(true);
    img.src = SIGNIN_PHOTO;
  }, []);
  if (user) return <Navigate to={PATH.DASHBOARD} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setMfaToken(await signIn(identifier.trim(), password));
    } catch (err) {
      if (err instanceof NotStaffError) setError(t.login.staffOnly);
      // An email the club does not know, or one with no password yet, is said so in the server's own words.
      else if (err instanceof ApiError && err.problems.some((p) => p.field === 'identifier')) setError(err.message);
      else if (err instanceof ApiError) setError(err.status === TOO_MANY ? t.login.tooMany : t.login.failed);
      else setError(t.login.offline);
    } finally {
      setBusy(false);
    }
  }

  async function google(credential: string, branchId?: string) {
    setError(null);
    try {
      setMfaToken(await signInWithGoogle(credential, branchId));
      setNeedsBranch(null);
    } catch (err) {
      if (err instanceof ApiError && err.problems.some((p) => p.field === 'branchId')) setNeedsBranch(credential);
      else setError(err instanceof ApiError ? err.message : t.login.offline);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!mfaToken) return;
    setBusy(true);
    setError(null);
    try {
      await signInWithCode(mfaToken, useRecovery ? { recoveryCode: code.trim() } : { code: code.trim() });
    } catch (err) {
      if (err instanceof NotStaffError) { setMfaToken(null); setError(t.login.staffOnly); }
      else if (err instanceof ApiError && err.status === TOO_MANY) setError(t.login.tooMany);
      else if (err instanceof ApiError && err.message.includes('too long')) { setMfaToken(null); setCode(''); setError(t.login.expired); }
      else if (err instanceof ApiError) { setError(t.login.codeFailed); setCode(''); }
      else setError(t.login.offline);
    } finally {
      setBusy(false);
    }
  }

  if (forgot) return <ForgotPassword identifier={identifier} welcome={welcome} onBack={(message) => { setForgot(false); setWelcome(false); setNotice(message ?? null); setPassword(''); setError(null); }} />;

  if (signingUp) return <SignUp options={options.data} onBack={(message, who) => { setSigningUp(false); setNotice(message ?? null); if (who) setIdentifier(who); setPassword(''); setError(null); }} />;

  if (mfaToken) {
    return (
      <main className={`login${hasPhoto ? ' has-photo' : ''}`}>
      <LoginArt />
        <form className="card" onSubmit={submitCode} noValidate>
          <Logo size={34} />
          <h1 className="title" style={{ fontSize: 26 }}>{t.login.codeTitle}</h1>
          <span className="sub">{useRecovery ? 'Enter one of your recovery codes. Each works once.' : t.login.codeHelp}</span>
          <div className="field">
            <label htmlFor="code">{useRecovery ? t.login.recoveryCode : t.login.code}</label>
            <input id="code" autoFocus autoComplete="one-time-code" inputMode={useRecovery ? 'text' : 'numeric'} maxLength={useRecovery ? 20 : 6}
              value={code} onChange={(e) => setCode(useRecovery ? e.target.value : e.target.value.replace(/\D/g, ''))} required />
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn" type="submit" disabled={busy || (useRecovery ? code.trim().length < 8 : code.length !== 6)}>{busy ? t.login.working : t.login.verify}</button>
          <button type="button" className="btn2 small" onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(null); }}>{useRecovery ? t.login.useApp : t.login.useRecovery}</button>
          <button type="button" className="btn2 small" onClick={() => { setMfaToken(null); setCode(''); setError(null); setPassword(''); }}>{t.login.back}</button>
        </form>
      </main>
    );
  }

  return (
    <main className={`login${hasPhoto ? ' has-photo' : ''}`}>
      <LoginArt />
      <div className="login-top"><LanguageButton /><button type="button" className="chip round" aria-label={t.shell.theme} onClick={toggleTheme}><Icon d={SUN} size={20} /></button></div>
      <form className="card" onSubmit={submit} noValidate>
        <Logo size={34} />
        <h1 className="title">{tr('Welcome back')}</h1>
        {idleNotice && <div className="hint" role="status">{tr('You were signed out after 30 minutes without activity. Please sign in again.')}</div>}
        <span className="sub">{t.login.subtitle}</span>
        <div className="field">
          <label htmlFor="identifier">{t.login.identifier}</label>
          <input id="identifier" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} required />
        </div>
        <div className="field">
          <div className="label-row">
            <label htmlFor="password">{t.login.password}</label>
            <button type="button" className="link-btn" onClick={() => { setForgot(true); setNotice(null); }}>{tr('Forgot password?')}</button>
          </div>
          <div className="pw">
            <input id="password" type={showPw ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button type="button" className="pw-eye" aria-label={tr(showPw ? 'Hide password' : 'Show password')} aria-pressed={showPw} onClick={() => setShowPw(!showPw)}><Icon d={showPw ? EYE_OFF : EYE} size={20} /></button>
          </div>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {notice && <div className="note" role="status">{notice}</div>}
        <button className="btn" type="submit" disabled={busy || !identifier || !password}>{busy ? t.login.working : t.login.submit}</button>
        {needsBranch && (
          <div className="field">
            <label htmlFor="gbranch">{tr('Welcome. Which branch will you ride at?')}</label>
            <Select id="gbranch" value="" onChange={(e) => e.target.value && void google(needsBranch, e.target.value)}>
              <option value="">{tr('Choose…')}</option>
              {options.data?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </div>
        )}
        {options.data?.googleClientId && (
          <>
            <div className="or"><span>{tr('or')}</span></div>
            <GoogleButton clientId={options.data.googleClientId} onCredential={(c) => void google(c)} />
          </>
        )}
        <p className="signup">
          {options.data?.selfSignup
            ? <>{tr('New rider or parent?')} <button type="button" className="link-btn" onClick={() => { setSigningUp(true); setNotice(null); }}>{tr('Create an account')}</button></>
            : <>{tr('Rider or parent?')} <button type="button" className="link-btn" onClick={() => { setWelcome(true); setForgot(true); setNotice(null); }}>{tr('First time here?')}</button></>}
        </p>
      </form>
    </main>
  );
}
