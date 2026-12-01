import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { t, tr } from '../i18n';
import { LanguageButton } from '../ui/LanguageButton';
import { Logo } from '../ui/Logo';
import { MyBookings } from './MyBookings';
import { MyRiders } from './MyRiders';
import { Slots } from './Slots';

const TABS = [
  { path: '/', label: 'Book a slot' },
  { path: '/my-bookings', label: 'My bookings' },
  { path: '/my-riders', label: 'My riders' },
];

/** What a parent or rider sees. One narrow bar across the top, so it works on a phone. */
export function CustomerApp() {
  const { branches, branchId, setBranchId, signOut } = useAuth();
  return (
    <div className="main portal">
      <div className="top">
        <span style={{ marginInlineEnd: 'auto' }}><Logo size={24} /></span>
        {branches.length > 1 && (
          <select className="chip" aria-label={t.shell.branch} value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <LanguageButton />
        <button className="chip" onClick={() => void signOut()}>{t.shell.signOut}</button>
      </div>
      <nav className="content portal-tabs">
        {TABS.map((x) => <NavLink key={x.path} to={x.path} end className={({ isActive }) => `btn2${isActive ? ' primary' : ' plain'}`}>{tr(x.label)}</NavLink>)}
      </nav>
      <main id="content" className="content">
        <Routes>
          <Route path="/" element={<Slots />} />
          <Route path="/my-bookings" element={<MyBookings />} />
          <Route path="/my-riders" element={<MyRiders />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
