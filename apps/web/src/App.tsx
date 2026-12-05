import { Suspense } from 'react';
import type { ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { menuFor, PATH, ROLE } from './constants';
import { Shell } from './layout/Shell';
import { Logo } from './ui/Logo';
import { t } from './i18n';
import { Login } from './pages/Login';
import { screen, ScreenLoading } from './ui/screen';

// Each screen is downloaded the first time it is opened, so nobody waits for screens they never use.
// The sign-in screen and the menu around the screens are part of the first download.
const Admin = screen(() => import('./pages/Admin').then((m) => m.Admin));
const ArenaSetup = screen(() => import('./pages/ArenaSetup').then((m) => m.ArenaSetup));
const Bookings = screen(() => import('./pages/Bookings').then((m) => m.Bookings));
const Attendance = screen(() => import('./pages/Attendance').then((m) => m.Attendance));
const Calendar = screen(() => import('./pages/Calendar').then((m) => m.Calendar));
const Comms = screen(() => import('./pages/Comms').then((m) => m.Comms));
const CustomerApp = screen(() => import('./portal/CustomerApp').then((m) => m.CustomerApp));
const Dashboard = screen(() => import('./pages/Dashboard').then((m) => m.Dashboard));
const Horses = screen(() => import('./pages/Horses').then((m) => m.Horses));
const Money = screen(() => import('./pages/Money').then((m) => m.Money));
const Offers = screen(() => import('./pages/Offers').then((m) => m.Offers));
const People = screen(() => import('./pages/people/People').then((m) => m.People));
const Progress = screen(() => import('./pages/Progress').then((m) => m.Progress));
const Reports = screen(() => import('./pages/Reports').then((m) => m.Reports));
const Security = screen(() => import('./pages/Security').then((m) => m.Security));
const Staff = screen(() => import('./pages/Staff').then((m) => m.Staff));

const PAGES: Record<string, ReactElement> = {
  dashboard: <Dashboard />, calendar: <Calendar />, bookings: <Bookings />, attendance: <Attendance />, people: <People />, horses: <Horses />, staff: <Staff />,
  money: <Money />, offers: <Offers />, arenas: <ArenaSetup />, progress: <Progress />, comms: <Comms />, reports: <Reports />, admin: <Admin />, security: <Security />,
};

// The screen for the address being opened is asked for straight away, alongside the sign-in check, so it does not have to
// wait for it. The sign-in page leads to the dashboard, so that is fetched while the person types.
const FIRST: Record<string, { preload: () => void }> = {
  [PATH.LOGIN]: Dashboard, [PATH.DASHBOARD]: Dashboard, [PATH.CALENDAR]: Calendar, [PATH.BOOKINGS]: Bookings, [PATH.ATTENDANCE]: Attendance, [PATH.PEOPLE]: People,
  [PATH.HORSES]: Horses, [PATH.STAFF]: Staff, [PATH.MONEY]: Money, [PATH.OFFERS]: Offers, [PATH.ARENAS]: ArenaSetup,
  [PATH.PROGRESS]: Progress, [PATH.COMMS]: Comms, [PATH.REPORTS]: Reports, [PATH.ADMIN]: Admin, [PATH.SECURITY]: Security,
};
FIRST[window.location.pathname]?.preload();

export function App() {
  const { user, ready, can } = useAuth();
  if (!ready) return <div className="boot" role="status" aria-label={t.shell.loading}><Logo size={34} /><span className="spinner" aria-hidden="true" /></div>;
  if (user?.role === ROLE.CUSTOMER) {
    return (
      <Routes>
        <Route path={PATH.LOGIN} element={<Navigate to={PATH.DASHBOARD} replace />} />
        <Route path="*" element={<Suspense fallback={<ScreenLoading />}><CustomerApp /></Suspense>} />
      </Routes>
    );
  }
  // When the club requires two-step sign-in and it is not set up yet, the Security screen is the only one there is.
  const mustSetUp = user?.mfaEnrollmentRequired === true;
  const allowed = (user ? menuFor(user.role, user.title, can) : []).filter((n) => !mustSetUp || n.key === 'security');
  return (
    <Routes>
      <Route path={PATH.LOGIN} element={<Login />} />
      <Route element={user ? <Shell /> : <Navigate to={PATH.LOGIN} replace />}>
        {allowed.map((n) => <Route key={n.key} path={n.path} element={PAGES[n.key]} />)}
      </Route>
      {/* Anything else: signed-out people go to the login page. Signed-in people go to the dashboard (a screen their role cannot open). */}
      <Route path="*" element={<Navigate to={user ? (mustSetUp ? PATH.SECURITY : PATH.DASHBOARD) : PATH.LOGIN} replace />} />
    </Routes>
  );
}
