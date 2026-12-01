import { useState } from 'react';
import type { FormEvent } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { errorText } from '../lib/useApi';
import { Logo } from '../ui/Logo';

export interface SignInOptions { googleClientId: string | null; branches: { id: string; name: string }[] }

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
        await post('/auth/register', { fullName: fullName.trim(), ...(id.includes('@') ? { email: id } : { phone: id.replace(/[ ()-]/g, '') }), ...(branchId ? { branchId } : {}) });
        setSent(true);
      } else {
        const who = id.includes('@') ? id : id.replace(/[ ()-]/g, '');
        await post('/auth/reset', { identifier: who, code, newPassword: password });
        onBack(tr('Your account is ready. Sign in with your new password.'), who);
      }
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }

  const ready = sent ? code.length === 6 && password.length >= 10 : !!fullName.trim() && !!id && (branches.length < 2 || !!branchId);
  return (
    <main className="login">
      <form className="card" onSubmit={go} noValidate>
        <Logo size={34} />
        <h1 className="title" style={{ fontSize: 26 }}>{tr('Create account')}</h1>
        <span className="sub">{sent ? tr('A 6-digit code has been sent to you. It works for 15 minutes.') : tr('For riders and parents. If the club already added you, use the same email or phone.')}</span>
        {!sent && <>
          <div className="field"><label htmlFor="sname">{tr('Your full name')}</label><input id="sname" autoComplete="name" value={fullName} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label htmlFor="sid">{tr('Email or phone')}</label><input id="sid" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} /></div>
          {branches.length > 1 && (
            <div className="field"><label htmlFor="sbranch">{tr('Club branch')}</label>
              <select id="sbranch" value={branchId} onChange={(e) => setBranch(e.target.value)}><option value="">{tr('Choose…')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            </div>
          )}
        </>}
        {sent && <>
          <div className="field"><label htmlFor="scode">{tr('Code')}</label><input id="scode" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></div>
          <div className="field"><label htmlFor="spw">{tr('New password')}</label><input id="spw" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /><span className="hint">{tr('At least 10 characters.')}</span></div>
        </>}
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn" type="submit" disabled={busy || !ready}>{sent ? tr('Finish') : tr('Send code')}</button>
        <button type="button" className="btn2 small" onClick={() => onBack()}>{tr('Back to sign in')}</button>
      </form>
    </main>
  );
}
