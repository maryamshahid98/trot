import { useState } from 'react';
import { Alert } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { tr } from '../i18n';
import { Btn, ErrorText, Field, Sheet, Text } from '../ui';
import { color } from '../theme';

/** Changing your own password. The server ends every sign-in, so you sign in again with the new one. */
export function ChangePassword({ onClose }: { onClose: () => void }) {
  const { signOut } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (next !== again) { setError(tr('The two new passwords are not the same.')); return; }
    setBusy(true); setError(null);
    try {
      await post('/auth/change-password', { currentPassword: current, newPassword: next });
      Alert.alert(tr('Password changed'), tr('Please sign in with the new password.'));
      await signOut();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const field = { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false } as const;
  return (
    <Sheet title={tr('Change password')} onClose={onClose}>
      <Text style={{ color: color.muted, lineHeight: 20 }}>{tr('Changing it signs you out on every device.')}</Text>
      <Field label={tr('Current password')} value={current} onChangeText={setCurrent} textContentType="password" {...field} />
      <Field label={tr('New password')} hint={tr('At least 10 characters, not an easy one to guess, and not one of your last 3 passwords.')} value={next} onChangeText={setNext} textContentType="newPassword" {...field} />
      <Field label={tr('New password again')} value={again} onChangeText={setAgain} textContentType="newPassword" {...field} />
      <ErrorText>{error}</ErrorText>
      <Btn kind="primary" title={busy ? tr('One moment…') : tr('Change password')} disabled={busy || !current || next.length < 10 || !again} onPress={() => void save()} />
    </Sheet>
  );
}
