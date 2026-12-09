import { applyLocale } from './i18n';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { AuthProvider } from './auth/AuthContext';
import { ToastProvider } from './ui/kit';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { installGlobalLogging } from './lib/log';
import { applyTheme, readTheme } from './ui/theme';
import './fonts';
import './theme.css';
import './design.css';

installGlobalLogging();
applyLocale();

applyTheme(readTheme());
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider><App /></ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
