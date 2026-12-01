import { useEffect, useRef } from 'react';
import { locale } from '../i18n';

const SCRIPT = 'https://accounts.google.com/gsi/client';
/** The widest Google will draw its button. */
const MAX_WIDTH = 400;
interface GoogleId { initialize: (o: { client_id: string; callback: (r: { credential: string }) => void }) => void; renderButton: (el: HTMLElement, o: Record<string, unknown>) => void }
const googleId = () => (window as unknown as { google?: { accounts?: { id?: GoogleId } } }).google?.accounts?.id;

/**
 * Google's own sign-in button (their rules do not allow drawing our own), sized to the form it sits in. The white version
 * is used in both themes: the dark one puts the logo in a white box that looks broken at full width.
 * Its script is loaded only when the club has set Google sign-in up.
 */
export function GoogleButton({ clientId, onCredential }: { clientId: string; onCredential: (credential: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onCredential);
  useEffect(() => { latest.current = onCredential; });
  useEffect(() => {
    let drawn = 0;
    const draw = () => {
      const id = googleId();
      const el = box.current;
      if (!id || !el) return;
      const width = Math.min(Math.floor(el.clientWidth), MAX_WIDTH);
      // Redrawn only when something it depends on really changed.
      if (!width || width === drawn) return;
      if (!drawn) id.initialize({ client_id: clientId, callback: (r) => latest.current(r.credential) });
      drawn = width;
      el.replaceChildren();
      id.renderButton(el, { type: 'standard', theme: 'outline', size: 'large', text: 'continue_with', shape: 'rectangular', logo_alignment: 'center', width, locale });
    };
    // The form changes width on small screens.
    const resized = new ResizeObserver(draw);
    if (box.current) resized.observe(box.current);
    let script: HTMLScriptElement | null = null;
    if (googleId()) draw();
    else {
      script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT}"]`);
      if (!script) {
        script = document.createElement('script');
        script.src = SCRIPT;
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener('load', draw);
    }
    return () => {
      resized.disconnect();
      script?.removeEventListener('load', draw);
    };
  }, [clientId]);
  return <div ref={box} className="google-slot" />;
}
