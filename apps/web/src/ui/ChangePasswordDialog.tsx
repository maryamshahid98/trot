import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { FormDialog } from './FormDialog';
import { useToast } from './kit';

/** Changing your own password, the same for every role. The server ends every sign-in, so you sign in again afterwards. */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const { signOut } = useAuth();
  const toast = useToast();
  return (
    <FormDialog title="Change password" submit="Change password" onClose={onClose}
      onDone={() => { onClose(); void signOut().then(() => toast('Password changed. Please sign in with the new password.')); }}
      fields={[
        { name: 'currentPassword', label: 'Current password', type: 'password', required: true },
        { name: 'newPassword', label: 'New password', type: 'password', required: true, hint: 'At least 10 characters, not an easy one to guess, and not one of your last 3 passwords.' },
        { name: 'confirm', label: 'New password again', type: 'password', required: true },
      ]}
      onSubmit={async (v) => {
        if (v.newPassword !== v.confirm) throw new Error('The two new passwords are not the same.');
        await post('/auth/change-password', { currentPassword: v.currentPassword, newPassword: v.newPassword });
      }} />
  );
}
