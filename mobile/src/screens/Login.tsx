import { useEffect, useRef, useState } from 'react';
import type { ComponentProps, ComponentRef, ElementType, RefObject } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { errorText, get, post } from '../api';
import { useAuth } from '../auth';
import { APP_NAME } from '../config';
import { Icon, ICON } from '../Icon';
import { tr } from '../i18n';
import { LogoMark } from '../Logo';
import { color, font } from '../theme';
import { ErrorText, Notice, Text } from '../ui';

/** How soon another code may be asked for. The server makes at most one a minute for an account. */
const WAIT_SECONDS = 60;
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
  // "First time here?" and "Forgot password?": 'ask' sends a code to the email, 'set' uses it to choose the password. Null is the ordinary sign-in.
  const [first, setFirst] = useState<'ask' | 'set' | null>(null);
  const [newPw, setNewPw] = useState('');
  // Which of the two links was tapped. The steps are the same; only the words differ.
  const [forgot, setForgot] = useState(false);
  const [wait, setWait] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // As on the website, the link is not shown where people create their own accounts.
  const [selfSignup, setSelfSignup] = useState(false);
  useEffect(() => { get<{ selfSignup: boolean }>('/auth/options').then((o) => setSelfSignup(o.selfSignup)).catch(() => {}); }, []);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  // The code step is the tallest. While the keyboard is up there, the green heading makes way so the button stays in view.
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setKeyboard(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setKeyboard(false));
    return () => { shown.remove(); hidden.remove(); };
  }, []);
  const tight = keyboard && first === 'set';
  const leave = (to: 'ask' | null, forgotten = false) => { setForgot(forgotten); setFirst(to); setCode(''); setNewPw(''); setPw(''); setShow(false); setError(null); setNotice(null); };
  // iPhone: no scroll view. Scrolling the form moved the fields away from their borders; the form is short, so the wrapper alone lifts it.
  const Body: ElementType = Platform.OS === 'ios' ? View : ScrollView;
  const bodyProps = Platform.OS === 'ios'
    ? { style: { flex: 1, justifyContent: 'flex-end' } }
    : { contentContainerStyle: { flexGrow: 1, justifyContent: 'flex-end' }, keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag', showsVerticalScrollIndicator: false };
  const ready = first ? !!id.trim() && (first === 'ask' || (code.length === 6 && newPw.length >= 10)) : mfa ? code.length > 0 : !!id.trim() && !!pw;
  const action = first === 'ask' ? tr('Send code') : first === 'set' ? (forgot ? tr('Change password') : tr('Set password')) : mfa ? tr('Verify') : tr('Sign in');
  const sendCode = async () => {
    await post('/auth/forgot', { identifier: id.trim() });
    setCode(''); setWait(WAIT_SECONDS);
  };
  const resend = async () => {
    if (busy || wait > 0) return;
    setBusy(true); setError(null); setNotice(null);
    try { await sendCode(); setNotice(tr('A new code has been sent. The earlier one no longer works.')); }
    catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  const go = async () => {
    if (busy || !ready) return;
    if (!mfa && !id.includes('@')) { setError(tr('Enter your email address.')); return; }
    Keyboard.dismiss();
    setBusy(true); setError(null); setNotice(null);
    try {
      if (first === 'ask') { await sendCode(); setFirst('set'); }
      else if (first === 'set') {
        await post('/auth/reset', { identifier: id.trim(), code, newPassword: newPw });
        leave(null);
        setNotice(tr('Your password is changed. Sign in with the new one.'));
      }
      else if (mfa) await signInWithCode(mfa, /^\d{6}$/.test(code) ? { code } : { recoveryCode: code });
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
          {tight ? <View style={{ height: 40 }} /> : (
            <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', justifyContent: 'flex-end', paddingHorizontal: 28, paddingTop: 70, paddingBottom: 28, gap: 14, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <LogoMark size={34} />
                <Text style={{ fontFamily: font.displayBold, fontSize: 28, letterSpacing: -1, color: '#FFFFFF' }}>{APP_NAME.toLowerCase()}<Text style={{ color: '#F0A27C', fontFamily: font.displayBold, fontSize: 28 }}>.</Text></Text>
              </View>
              <Text style={{ fontFamily: font.displayBold, fontSize: 38, lineHeight: 44, letterSpacing: -1.2, color: '#FFFFFF' }}>{first ? (forgot ? tr('Forgot password') : tr('First time here?')) : mfa ? tr('One more step') : tr('Welcome back')}</Text>
              <Text style={{ color: 'rgba(255,255,255,0.78)', fontSize: 16.5, lineHeight: 24 }}>{first === 'ask' ? (forgot ? tr('Enter your email and we will send you a code.') : tr('Enter the email you gave the club. We will send you a code to set your password.'))
                : first === 'set' ? tr('A 6-digit code has been sent to your email. It works for 10 minutes.')
                : mfa ? tr('Enter the code from your authenticator app.') : tr('Sign in to book rides and see your packages.')}</Text>
            </View>
          )}
          <View style={{ backgroundColor: color.card, borderTopLeftRadius: 36, borderTopRightRadius: 36, paddingHorizontal: 24, paddingTop: 28, paddingBottom: 38, gap: 14, width: '100%', maxWidth: 520, alignSelf: 'center' }}>
            {first
              ? <>
                <Input icon={ICON.mail} placeholder={tr('Email')} value={id} onChangeText={setId} editable={first === 'ask'} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" returnKeyType="go" onSubmitEditing={() => void go()} />
                {first === 'set' && <>
                  <Input icon={ICON.check} placeholder={tr('Code')} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ''))} maxLength={6} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" />
                  {/* Marked as a code too, so iPhone's "strong password" overlay does not take the field over. */}
                  <Input icon={ICON.lock} placeholder={tr('New password')} value={newPw} onChangeText={setNewPw} secureTextEntry={!show} textContentType="oneTimeCode" returnKeyType="go" onSubmitEditing={() => void go()}
                    last={<Pressable accessibilityRole="button" accessibilityLabel={show ? tr('Hide password') : tr('Show password')} hitSlop={12} onPress={() => setShow((v) => !v)}><Icon d={show ? ICON.eyeOff : ICON.eye} size={20} tint={color.muted} /></Pressable>} />
                  <Text style={{ color: color.muted, fontSize: 13.5 }}>{tr('At least 10 characters, not an easy one to guess.')}</Text>
                  {!tight && <Text style={{ color: color.muted, fontSize: 13.5 }}>{tr('No code? Check your spam or junk folder.')}</Text>}
                </>}
              </>
              : mfa
              ? <Input icon={ICON.lock} placeholder={tr('Code from your authenticator app')} value={code} onChangeText={setCode} keyboardType="number-pad" autoFocus returnKeyType="go" onSubmitEditing={() => void go()} />
              : <>
                <Input icon={ICON.mail} placeholder={tr('Email')} value={id} onChangeText={setId} keyboardType="email-address" autoComplete="email" textContentType="emailAddress" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => pwRef.current?.focus()} />
                {/* Same keyboard as the email field, so moving between the two does not resize the keyboard and make the form jump. */}
                <Input icon={ICON.lock} inputRef={pwRef} placeholder={tr('Password')} value={pw} onChangeText={setPw} secureTextEntry={!show} keyboardType="email-address" autoComplete="password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void go()}
                  last={<Pressable accessibilityRole="button" accessibilityLabel={show ? tr('Hide password') : tr('Show password')} hitSlop={12} onPress={() => setShow((v) => !v)}><Icon d={show ? ICON.eyeOff : ICON.eye} size={20} tint={color.muted} /></Pressable>} />
                <Pressable accessibilityRole="button" onPress={() => leave('ask', true)} style={{ alignSelf: 'flex-end', marginTop: -6, paddingVertical: 4 }}><Text style={{ color: color.accentText, fontFamily: font.semi, fontSize: 14.5 }}>{tr('Forgot password?')}</Text></Pressable>
              </>}
            <ErrorText>{error}</ErrorText>
            <Notice tone="info">{notice}</Notice>
            <Pressable accessibilityRole="button" accessibilityLabel={action} disabled={busy || !ready} onPress={() => void go()}
              style={{ height: 56, borderRadius: 28, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center', opacity: busy || !ready ? 0.45 : 1, marginTop: 4 }}>
              <Text style={{ color: color.accentInk, fontFamily: font.semi, fontSize: 17 }}>{busy ? tr('One moment…') : action}</Text>
            </Pressable>
            {first === 'set' && <Pressable accessibilityRole="button" disabled={busy || wait > 0} onPress={() => void resend()} style={{ alignSelf: 'center', padding: 6, opacity: busy || wait > 0 ? 0.5 : 1 }}><Text style={{ color: color.accentText, fontFamily: font.semi }}>{wait > 0 ? `${tr('Resend code')} (${wait}s)` : tr('Resend code')}</Text></Pressable>}
            {first && <Pressable accessibilityRole="button" onPress={() => leave(null)} style={{ alignSelf: 'center', padding: 6 }}><Text style={{ color: color.muted, fontFamily: font.semi }}>{tr('Back to sign in')}</Text></Pressable>}
            {!first && !mfa && !selfSignup && <Pressable accessibilityRole="button" onPress={() => leave('ask')} style={{ alignSelf: 'center', padding: 6 }}><Text style={{ color: color.muted }}>{tr('Rider or parent?')} <Text style={{ color: color.accentText, fontFamily: font.semi }}>{tr('First time here?')}</Text></Text></Pressable>}
            {mfa ? <Pressable accessibilityRole="button" onPress={() => { setMfa(null); setCode(''); setError(null); }} style={{ alignSelf: 'center', padding: 6 }}><Text style={{ color: color.muted, fontFamily: font.semi }}>{tr('Back')}</Text></Pressable> : null}
          </View>
        </Body>
      </KeyboardAvoidingView>
      </Pressable>
    </View>
  );
}
