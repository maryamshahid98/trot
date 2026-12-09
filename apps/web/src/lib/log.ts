import { API_URL, CLIENT_HEADER } from '../constants';

/** render: a screen crashed. error / promise: a script error nothing caught. api: a request failed with a server error or no answer. */
export type ReportKind = 'render' | 'error' | 'promise' | 'api';
interface Detail { call?: string; status?: number; requestId?: string }

/** A page that is stuck in an error loop must not flood the log: after this many reports, the rest of the visit is only written to the console. */
const MAX_REPORTS = 10;
let sent = 0;
const seen = new Set<string>();

// The server refuses control characters and half an emoji, so a report containing one would be lost. Both are replaced.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const clean = (s: string, max: number) => s.slice(0, max).replace(CONTROL, ' ');

/** The address without its query string, which can hold search terms or names. */
const noQuery = (s: string) => s.split('?')[0].split('#')[0];

/**
 * Writes a problem to the browser console and sends it to the API, which puts it in the server log next to the server's own errors.
 * Never throws and never waits: reporting a problem must not cause one. Nothing typed by the person is included, only what failed and where.
 */
export function reportProblem(kind: ReportKind, error: unknown, detail: Detail = {}): void {
  try {
    const e = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown error');
    console.error(`[${kind}]`, error, detail);
    const page = noQuery(window.location.pathname);
    const key = `${kind}|${e.message}|${page}|${detail.call ?? ''}`;
    if (seen.has(key) || sent >= MAX_REPORTS) return; // the same failure repeating tells nothing new
    seen.add(key);
    sent += 1;
    const body = {
      kind,
      message: clean(e.message || e.name, 500),
      stack: e.stack ? clean(e.stack, 4_000) : undefined,
      page: clean(page, 200),
      call: detail.call ? clean(noQuery(detail.call), 200) : undefined,
      status: detail.status,
      requestId: detail.requestId ? clean(detail.requestId, 64) : undefined,
    };
    void fetch(`${API_URL}/client-logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CLIENT_HEADER.name]: CLIENT_HEADER.value },
      body: JSON.stringify(body),
      keepalive: true, // still sent if the page is closing or reloading
    }).catch(() => { /* the server cannot be reached: the console line above is all there is */ });
  } catch { /* see above */ }
}

/** Catches script errors and rejected promises that no screen handled. Call once, when the portal starts. */
export function installGlobalLogging(): void {
  window.addEventListener('error', (ev) => {
    if (/ResizeObserver loop/.test(ev.message)) return; // a harmless browser notice, not a fault
    reportProblem('error', ev.error ?? ev.message);
  });
  window.addEventListener('unhandledrejection', (ev) => reportProblem('promise', ev.reason));
}
