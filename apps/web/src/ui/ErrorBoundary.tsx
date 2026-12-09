import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { reportProblem } from '../lib/log';
import { t } from '../i18n';

/** Without this, one crashing screen leaves a blank page and nothing in any log. Now: a message, a reload button, and a report to the server log. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportProblem('render', Object.assign(new Error(error.message), { stack: `${error.stack ?? ''}\nComponent stack:${info.componentStack ?? ''}` }));
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="boot" role="alert">
        <span>{t.shell.crashed}</span>
        <button className="chip" onClick={() => window.location.reload()}>{t.shell.reload}</button>
      </div>
    );
  }
}
