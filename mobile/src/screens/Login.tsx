import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { errorText } from '../api';
import { useAuth } from '../auth';
import { tr } from '../i18n';
import { Logo } from '../Logo';
import { color, radius, space } from '../theme';
import { Btn, ErrorText, Field, Sub } from '../ui';

export function Login() {
  const { signIn, signInWithCode } = useAuth();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setError(null);
    try {
      if (mfa) await signInWithCode(mfa, /^\d{6}$/.test(code) ? { code } : { recoveryCode: code });
      else setMfa(await signIn(id.trim(), pw));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: color.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: space.l }} keyboardShouldPersistTaps="handled">
        <View style={{ backgroundColor: color.card, borderRadius: radius.card, padding: 28, gap: 14 }}>
          <Logo size={34} />
          <Sub>{tr('Sign in to your riding club')}</Sub>
          {mfa ? <Field label={tr('Code from your authenticator app')} value={code} onChangeText={setCode} keyboardType="number-pad" autoFocus />
            : <View style={{ gap: 14 }}>
              <Field label={tr('Email or mobile number')} value={id} onChangeText={setId} keyboardType="email-address" autoComplete="username" />
              <Field label={tr('Password')} value={pw} onChangeText={setPw} secureTextEntry autoComplete="password" />
            </View>}
          <ErrorText>{error}</ErrorText>
          <Btn kind="primary" title={mfa ? tr('Verify') : tr('Sign in')} disabled={busy || (mfa ? !code : !id || !pw)} onPress={() => void go()} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
