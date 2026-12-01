import { useEffect, useRef } from 'react';
import { locale } from '../i18n';

const SCRIPT = 'https://accounts.google.com/gsi/client';
interface GoogleId { initialize: (o: { client_id: string; callback: (r: { credential: string }) => void }) => void; renderButton: (el: HTMLElement, o: Record<string, unknown>) => void }
const googleId = () => (window as unknown as { google?: { accounts?: { id?: GoogleId } } }).google?.accounts?.id;

/** Google's own sign-in button. Its script is loaded only when the club has set Google sign-in up. */
export function GoogleButton({ clientId, onCredential }: { clientId: string; onCredential: (credential: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onCredential);
  useEffect(() => { latest.current = onCredential; });
  useEffect(() => {
    const draw = () => {
      const id = googleId();
      if (!id || !box.current) return;
      id.initialize({ client_id: clientId, callback: (r) => latest.current(r.credential) });
      id.renderButton(box.current, { theme: 'outline', size: 'large', width: 320, locale });
    };
    if (googleId()) { draw(); return; }
    let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = SCRIPT;
      script.async = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', draw);
    return () => script.removeEventListener('load', draw);
  }, [clientId]);
  return <div ref={box} style={{ display: 'flex', justifyContent: 'center', minHeight: 44 }} />;
}
