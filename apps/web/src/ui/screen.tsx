import { lazy } from 'react';
import type { ComponentType } from 'react';
import { t } from '../i18n';

export function ScreenLoading() {
  return <div className="boot" role="status" aria-label={t.shell.loading}><span className="spinner" aria-hidden="true" /></div>;
}

/** Shown when a screen's file cannot be fetched: no connection, or the site was updated while this page was open. */
function ScreenFailed() {
  return (
    <div className="boot" role="alert">
      <span>{t.shell.screenFailed}</span>
      <button className="chip" onClick={() => window.location.reload()}>{t.shell.reload}</button>
    </div>
  );
}

/**
 * A screen that is downloaded the first time it is shown, or earlier by calling preload(). Needs a Suspense around it.
 */
export function screen(load: () => Promise<ComponentType>) {
  let file: Promise<{ default: ComponentType }> | undefined;
  const fetchOnce = () => (file ??= load().then<{ default: ComponentType }, { default: ComponentType }>((Screen) => ({ default: Screen }), () => ({ default: ScreenFailed })));
  return Object.assign(lazy(fetchOnce), { preload: () => void fetchOnce() });
}
