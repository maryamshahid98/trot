import { useState } from 'react';
import { Select } from '../ui/Select';
import { ChangePasswordDialog } from '../ui/ChangePasswordDialog';
import { useAuth } from '../auth/AuthContext';
import { t, tr } from '../i18n';
import { useLevelNames } from '../lib/levelNames';
import { LanguageButton } from '../ui/LanguageButton';
import { Logo } from '../ui/Logo';
import { MyBookings } from './MyBookings';

/**
 * What a parent or rider sees: their coming bookings, which they may move or cancel. Booking and adding riders are done by
 * the club. One narrow bar across the top, so it works on a phone.
 */
export function CustomerApp() {
  const { branches, branchId, setBranchId, signOut } = useAuth();
  const levelNames = useLevelNames();
  const [password, setPassword] = useState(false);
  return (
    <div className="main portal">
      <div className="top">
        <span style={{ marginInlineEnd: 'auto' }}><Logo size={24} /></span>
        {branches.length > 1 && (
          <Select className="chip" aria-label={t.shell.branch} value={branchId ?? ''} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        )}
        <LanguageButton />
        <button className="chip" onClick={() => setPassword(true)}>{tr('Change password')}</button>
        <button className="chip" onClick={() => void signOut()}>{t.shell.signOut}</button>
      </div>
      <main id="content" className="content" key={levelNames}>
        <MyBookings />
      </main>
      {password && <ChangePasswordDialog onClose={() => setPassword(false)} />}
    </div>
  );
}
