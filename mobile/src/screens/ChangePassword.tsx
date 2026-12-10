import { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { Icon, ICON } from '../Icon';
import { tr } from '../i18n';
import { Btn, ErrorText, Field, Sheet, Text } from '../ui';
import { color, font } from '../theme';

/** Changing your own password. The server ends every sign-in, so you sign in again with the new one. */
export function ChangePassword({ onClose }: { onClose: () => void }) {
  const { signOut } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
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
  // The new-password fields are marked as codes, so iPhone's "strong password" overlay does not take them over.
  const field = { secureTextEntry: !show, autoCapitalize: 'none', autoCorrect: false } as const;
  return (
    <Sheet title={tr('Change password')} onClose={onClose}>
      <Text style={{ color: color.muted, lineHeight: 20 }}>{tr('Changing it signs you out on every device.')}</Text>
      {/* The fields sit on a card, so they stand out from the page in both light and dark. */}
      <View style={{ backgroundColor: color.card, borderRadius: 26, padding: 18, gap: 16 }}>
        <Field label={tr('Current password')} value={current} onChangeText={setCurrent} textContentType="password" {...field} />
        <Field label={tr('New password')} hint={tr('At least 10 characters, not an easy one to guess, and not one of your last 3 passwords.')} value={next} onChangeText={setNext} textContentType="oneTimeCode" {...field} />
        <Field label={tr('New password again')} value={again} onChangeText={setAgain} textContentType="oneTimeCode" {...field} />
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: show }} onPress={() => setShow((v) => !v)} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start' }}>
          <Icon d={show ? ICON.eyeOff : ICON.eye} size={20} tint={color.accent} />
          <Text style={{ color: color.accentText, fontFamily: font.semi, fontSize: 14.5 }}>{show ? tr('Hide passwords') : tr('Show passwords')}</Text>
        </Pressable>
      </View>
      <ErrorText>{error}</ErrorText>
      <Btn kind="primary" title={busy ? tr('One moment…') : tr('Change password')} disabled={busy || !current || next.length < 10 || !again} onPress={() => void save()} />
    </Sheet>
  );
}
