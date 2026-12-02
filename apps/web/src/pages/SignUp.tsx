import { Select } from '../ui/Select';
import { useState } from 'react';
import { LoginArt } from '../ui/LoginArt';
import type { FormEvent } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { errorText } from '../lib/useApi';
import { Logo } from '../ui/Logo';
import { isEmail } from '../constants';
import { CODE_MINUTES, ResendCode } from './ResendCode';

export interface SignInOptions { googleClientId: string | null; selfSignup?: boolean; branches: { id: string; name: string }[] }

/** A new parent or rider: say who you are, then use the code we send to choose a password. */
export function SignUp({ options, onBack }: { options: SignInOptions | null; onBack: (message?: string, identifier?: string) => void }) {
  const [fullName, setName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [branchId, setBranch] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const branches = options?.branches ?? [];
  const id = identifier.trim();

  async function go(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!sent) {
        await post('/auth/register', { fullName: fullName.trim(), email: id, ...(branchId ? { branchId } : {}) });
        setSent(true);
      } else {
        await post('/auth/reset', { identifier: id, code, newPassword: password });
        onBack(tr('Your account is ready. Sign in with your new password.'), id);
      }
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  const ready = sent ? code.length === 6 && password.length >= 10 : !!fullName.trim() && isEmail(id) && (branches.length < 2 || !!branchId);
  return (
    <main className="login">
      <LoginArt />
      <form className="card" onSubmit={go} noValidate>
        <Logo size={34} />
        <h1 className="title" style={{ fontSize: 26 }}>{tr('Create account')}</h1>
        <span className="sub">{sent ? `${tr('A 6-digit code has been sent to you. It works for')} ${CODE_MINUTES} ${tr('minutes.')}` : tr('For riders and parents. If the club already added you, use the same email.')}</span>
        {!sent && <>
          <div className="field"><label htmlFor="sname">{tr('Your full name')}</label><input id="sname" autoComplete="name" value={fullName} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label htmlFor="sid">{tr('Email')}</label><input id="sid" type="email" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></div>
          {branches.length > 1 && (
            <div className="field"><label htmlFor="sbranch">{tr('Club branch')}</label>
              <Select id="sbranch" value={branchId} onChange={(e) => setBranch(e.target.value)}><option value="">{tr('Choose…')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
            </div>
          )}
        </>}
        {sent && <>
          <div className="field"><label htmlFor="scode">{tr('Code')}</label><input id="scode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></div>
          <div className="field"><label htmlFor="spw">{tr('New password')}</label><input id="spw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /><span className="hint">{tr('At least 10 characters.')}</span></div>
        </>}
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn" type="submit" disabled={busy || !ready}>{sent ? tr('Finish') : tr('Send code')}</button>
        {sent && <ResendCode identifier={id} onResent={() => { setCode(''); setError(null); }} />}
        <button type="button" className="btn2 small" onClick={() => onBack()}>{tr('Back to sign in')}</button>
      </form>
    </main>
  );
}
