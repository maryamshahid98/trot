import { useRef, useState } from 'react';
import type { ComponentProps, ComponentRef, RefObject } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { errorText } from '../api';
import { useAuth } from '../auth';
import { APP_NAME } from '../config';
import { Icon, ICON } from '../Icon';
import { tr } from '../i18n';
import { LogoMark } from '../Logo';
import { color, font } from '../theme';
import { ErrorText, Text } from '../ui';

type Field = ComponentRef<typeof TextInput>;
/** One input with an icon in front: it gets an accent edge while it has the cursor. */
function Input({ icon, inputRef, last, ...p }: ComponentProps<typeof TextInput> & { icon: string; inputRef?: RefObject<Field | null>; last?: React.ReactNode }) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ height: 56, borderRadius: 16, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 12, backgroundColor: color.field, borderWidth: 1.5, borderColor: focus ? color.accent : 'transparent' }}>
      <Icon d={icon} size={20} tint={focus ? color.accent : color.muted} />
      <TextInput ref={inputRef} placeholderTextColor={color.muted} selectionColor={color.accent} autoCapitalize="none" autoCorrect={false}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} {...p}
        style={{ flex: 1, height: 56, fontSize: 16.5, color: color.ink, fontFamily: font.medium, paddingVertical: 0 }} />
      {last}
    </View>
  );
}

export function Login() {
  const { signIn, signInWithCode } = useAuth();
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pwRef = useRef<Field>(null);
  const ready = mfa ? code.length > 0 : !!id.trim() && !!pw;
  const go = async () => {
    if (busy || !ready) return;
    Keyboard.dismiss();
    setBusy(true); setError(null);
    try {
      if (mfa) await signInWithCode(mfa, /^\d{6}$/.test(code) ? { code } : { recoveryCode: code });
      else setMfa(await signIn(id.trim(), pw));
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  return (
    <View style={{ flex: 1, backgroundColor: '#0B2A1E' }}>
      <LinearGradient colors={['#0A261B', '#145038', '#1F7A4F']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <View pointerEvents="none" style={{ position: 'absolute', top: -90, right: -100, width: 320, height: 320, borderRadius: 160, backgroundColor: 'rgba(210,105,58,0.30)' }} />
      <View pointerEvents="none" style={{ position: 'absolute', top: 190, left: -130, width: 270, height: 270, borderRadius: 135, backgroundColor: 'rgba(255,255,255,0.07)' }} />
      {/* The keyboard pushes the form up on both phones, so the field you are typing in is never hidden. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}>
          <View style={{ flex: 1, minHeight: 240, justifyContent: 'flex-end', paddingHorizontal: 28, paddingTop: 70, paddingBottom: 28, gap: 14, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <LogoMark size={34} />
              <Text style={{ fontFamily: font.displayBold, fontSize: 28, letterSpacing: -1, color: '#FFFFFF' }}>{APP_NAME.toLowerCase()}<Text style={{ color: '#F0A27C', fontFamily: font.displayBold, fontSize: 28 }}>.</Text></Text>
            </View>
            <Text style={{ fontFamily: font.displayBold, fontSize: 38, lineHeight: 44, letterSpacing: -1.2, color: '#FFFFFF' }}>{mfa ? tr('One more step') : tr('Welcome back')}</Text>
            <Text style={{ color: 'rgba(255,255,255,0.78)', fontSize: 16.5, lineHeight: 24 }}>{mfa ? tr('Enter the code from your authenticator app.') : tr('Sign in to book rides and see your packages.')}</Text>
          </View>
          <View style={{ backgroundColor: color.card, borderTopLeftRadius: 36, borderTopRightRadius: 36, paddingHorizontal: 24, paddingTop: 28, paddingBottom: 38, gap: 14, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
            {mfa
              ? <Input icon={ICON.lock} placeholder={tr('Code from your authenticator app')} value={code} onChangeText={setCode} keyboardType="number-pad" autoFocus returnKeyType="go" onSubmitEditing={() => void go()} />
              : <>
                <Input icon={ICON.mail} placeholder={tr('Email or mobile number')} value={id} onChangeText={setId} keyboardType="email-address" autoComplete="username" textContentType="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => pwRef.current?.focus()} />
                <Input icon={ICON.lock} inputRef={pwRef} placeholder={tr('Password')} value={pw} onChangeText={setPw} secureTextEntry={!show} autoComplete="password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void go()}
                  last={<Pressable accessibilityRole="button" accessibilityLabel={show ? tr('Hide password') : tr('Show password')} hitSlop={12} onPress={() => setShow((v) => !v)}><Icon d={show ? ICON.eyeOff : ICON.eye} size={20} tint={color.muted} /></Pressable>} />
              </>}
            <ErrorText>{error}</ErrorText>
            <Pressable accessibilityRole="button" accessibilityLabel={mfa ? tr('Verify') : tr('Sign in')} disabled={busy || !ready} onPress={() => void go()}
              style={{ height: 56, borderRadius: 28, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center', opacity: busy || !ready ? 0.45 : 1, marginTop: 4 }}>
              <Text style={{ color: color.accentInk, fontFamily: font.semi, fontSize: 17 }}>{busy ? tr('One moment…') : mfa ? tr('Verify') : tr('Sign in')}</Text>
            </Pressable>
            {mfa ? <Pressable accessibilityRole="button" onPress={() => { setMfa(null); setCode(''); setError(null); }} style={{ alignSelf: 'center', padding: 6 }}><Text style={{ color: color.muted, fontFamily: font.semi }}>{tr('Back')}</Text></Pressable> : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}
