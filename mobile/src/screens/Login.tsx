import { useRef, useState } from 'react';
import type { ComponentProps, ComponentRef, ElementType, RefObject } from 'react';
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
/**
 * One input with an icon in front. While it has the cursor, its icon and cursor turn accent.
 * There is no border that changes on focus: on iPhone that border was drawn away from the field while the keyboard moved the form.
 * The icon (and the show/hide button) just sit on top of the field.
 */
function Input({ icon, inputRef, last, ...p }: ComponentProps<typeof TextInput> & { icon: string; inputRef?: RefObject<Field | null>; last?: React.ReactNode }) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ height: 56, justifyContent: 'center' }}>
      <TextInput ref={inputRef} placeholderTextColor={color.muted} selectionColor={color.accent} autoCapitalize="none" autoCorrect={false}
        onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} {...p}
        style={{ height: 56, borderRadius: 16, backgroundColor: color.field, paddingLeft: 48, paddingRight: last ? 52 : 16, paddingVertical: 0, fontSize: 16.5, color: color.ink, fontFamily: font.medium }} />
      <View pointerEvents="none" style={{ position: 'absolute', left: 16 }}><Icon d={icon} size={20} tint={focus ? color.accent : color.muted} /></View>
      {last ? <View style={{ position: 'absolute', right: 16 }}>{last}</View> : null}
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
  // iPhone: no scroll view. Scrolling the form moved the fields away from their borders; the form is short, so the wrapper alone lifts it.
  const Body: ElementType = Platform.OS === 'ios' ? View : ScrollView;
  const bodyProps = Platform.OS === 'ios'
    ? { style: { flex: 1, justifyContent: 'flex-end' } }
    : { contentContainerStyle: { flexGrow: 1, justifyContent: 'flex-end' }, keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag', showsVerticalScrollIndicator: false };
  const ready = mfa ? code.length > 0 : !!id.trim() && !!pw;
  const go = async () => {
    if (busy || !ready) return;
    if (!mfa && !id.includes('@')) { setError(tr('Enter your email address.')); return; }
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
      {/* The keyboard pushes the form up on both phones, so the field you are typing in is never hidden. On iPhone the scroll view does it by itself; two things pushing at once moved the fields away from their borders. */}
      {/* A tap outside the fields closes the keyboard. */}
      <Pressable accessible={false} style={{ flex: 1 }} onPress={Keyboard.dismiss}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Body {...bodyProps}>
          <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', justifyContent: 'flex-end', paddingHorizontal: 28, paddingTop: 70, paddingBottom: 28, gap: 14, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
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
                <Input icon={ICON.mail} placeholder={tr('Email')} value={id} onChangeText={setId} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => pwRef.current?.focus()} />
                {/* Same keyboard as the email field, so moving between the two does not resize the keyboard and make the form jump. */}
                <Input icon={ICON.lock} inputRef={pwRef} placeholder={tr('Password')} value={pw} onChangeText={setPw} secureTextEntry={!show} keyboardType="email-address" autoComplete="password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void go()}
                  last={<Pressable accessibilityRole="button" accessibilityLabel={show ? tr('Hide password') : tr('Show password')} hitSlop={12} onPress={() => setShow((v) => !v)}><Icon d={show ? ICON.eyeOff : ICON.eye} size={20} tint={color.muted} /></Pressable>} />
              </>}
            <ErrorText>{error}</ErrorText>
            <Pressable accessibilityRole="button" accessibilityLabel={mfa ? tr('Verify') : tr('Sign in')} disabled={busy || !ready} onPress={() => void go()}
              style={{ height: 56, borderRadius: 28, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center', opacity: busy || !ready ? 0.45 : 1, marginTop: 4 }}>
              <Text style={{ color: color.accentInk, fontFamily: font.semi, fontSize: 17 }}>{busy ? tr('One moment…') : mfa ? tr('Verify') : tr('Sign in')}</Text>
            </Pressable>
            {mfa ? <Pressable accessibilityRole="button" onPress={() => { setMfa(null); setCode(''); setError(null); }} style={{ alignSelf: 'center', padding: 6 }}><Text style={{ color: color.muted, fontFamily: font.semi }}>{tr('Back')}</Text></Pressable> : null}
          </View>
        </Body>
      </KeyboardAvoidingView>
      </Pressable>
    </View>
  );
}
