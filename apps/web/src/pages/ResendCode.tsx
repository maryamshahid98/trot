import { useEffect, useState } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { errorText } from '../lib/useApi';

/** How long a code works, and how soon another may be asked for. The server decides both; these only describe them. */
export const CODE_MINUTES = 10;
const WAIT_SECONDS = 60;

/** Sends a fresh code. It waits a minute first, because the server makes at most one code a minute for an account. */
export function ResendCode({ identifier, onResent }: { identifier: string; onResent: () => void }) {
  const [wait, setWait] = useState(WAIT_SECONDS);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function resend() {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      await post('/auth/forgot', { identifier });
      onResent();
      setWait(WAIT_SECONDS);
      setNote(tr('A new code has been sent. The earlier one no longer works.'));
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }

  return (
    <>
      {note && <span className="sub" role="status">{note}</span>}
      {error && <div className="error" role="alert">{error}</div>}
      <span className="hint">{tr('No code? Check your spam or junk folder.')}</span>
      <button type="button" className="btn2 small" disabled={busy || wait > 0} onClick={() => void resend()}>
        {wait > 0 ? `${tr('Resend code')} (${wait}s)` : tr('Resend code')}
      </button>
    </>
  );
}
