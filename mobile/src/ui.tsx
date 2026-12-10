import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActivityIndicator, Animated, Easing, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text as RNText, TextInput, useWindowDimensions, View, PanResponder } from 'react-native';
import type { TextInputProps, TextProps, ViewStyle } from 'react-native';
import { useAuth } from './auth';
import { goTo } from './nav/ref';
import { fmtDayNum, fmtMonth, fmtWeekday } from './format';
import type { When } from './format';
import { tr } from './i18n';
import { Icon, ICON } from './Icon';
import { color, font, onScheme, radius, space } from './theme';
import type { Query } from './useQuery';

/** Text in the app's own font and colour. Use this instead of react-native's Text. */
export const Text = ({ style, ...p }: TextProps) => <RNText maxFontSizeMultiplier={1.5} {...p} style={[{ fontFamily: font.body, color: color.ink }, style]} />;

/** Pill buttons as on the web: the one main action is coral with Fraunces type, the rest are white with a hairline edge. */
export function Btn({ title, onPress, kind = 'plain', disabled, small, onDark }: { title: string; onPress: () => void; kind?: 'primary' | 'danger' | 'plain' | 'dark'; disabled?: boolean; small?: boolean; onDark?: boolean }) {
  const bg = kind === 'primary' ? color.accent : kind === 'dark' ? color.pillOn : kind === 'danger' ? color.badBg : onDark ? 'rgba(255,255,255,0.16)' : color.alt;
  const fg = kind === 'primary' ? color.accentInk : kind === 'dark' ? color.pillOnInk : kind === 'danger' ? color.badFg : onDark ? '#FFFFFF' : color.ink;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.btn, small ? s.btnSmall : s.btnBig, { backgroundColor: bg, opacity: disabled ? 0.4 : pressed ? 0.8 : 1 }]}>
      <Text style={{ color: fg, fontFamily: font.semi, fontSize: small ? 14 : 16 }}>{title}</Text>
    </Pressable>
  );
}
/** A choosing pill (a tab, a ride type, a date): dark when chosen. */
export function Pill({ text, on, onPress }: { text: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={{ height: 40, paddingHorizontal: 18, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: on ? color.pillOn : color.alt }}>
      <Text style={{ color: on ? color.pillOnInk : color.ink, fontFamily: font.semi, fontSize: 14 }}>{text}</Text>
    </Pressable>
  );
}
export const Card = ({ title, children }: { title?: string; children: ReactNode }) => (
  <View style={s.card}>{title ? <Text style={s.cardTitle}>{title}</Text> : null}{children}</View>
);
export const Sub = ({ children, style }: { children: ReactNode; style?: object }) => <Text style={[s.sub, style]}>{children}</Text>;
/** The big page title; it is a little smaller on narrow phones and larger on tablets. */
export function Heading({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const size = width < 360 ? 27 : width >= 700 ? 38 : 32;
  return <Text style={[s.h1, { color: color.onBg, fontSize: size, lineHeight: Math.round(size * 1.2) }]}>{children}</Text>;
}
/** A message that needs attention: a soft tinted card with an icon, a short title and the words. `warn` is for "not possible, here is why", `error` for something that went wrong. */
export function Notice({ children, title, tone = 'error' }: { children?: string | null; title?: string; tone?: 'error' | 'warn' | 'info' }) {
  if (!children) return null;
  const bg = tone === 'error' ? color.badBg : tone === 'warn' ? color.warnBg : color.alt;
  const fg = tone === 'error' ? color.badFg : tone === 'warn' ? color.warnFg : color.ink;
  return (
    <View accessibilityRole="alert" style={{ flexDirection: 'row', gap: 12, padding: 14, borderRadius: 20, backgroundColor: bg }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center' }}><Icon d={tone === 'info' ? ICON.info : ICON.alert} size={17} tint={fg} /></View>
      <View style={{ flex: 1, gap: 2, justifyContent: 'center' }}>
        {title ? <Text style={{ fontFamily: font.semi, fontSize: 14.5, color: fg }}>{title}</Text> : null}
        <Text style={{ fontSize: 14, lineHeight: 20, color: fg }}>{children}</Text>
      </View>
    </View>
  );
}
export const ErrorText = ({ children }: { children?: string | null }) => <Notice>{children}</Notice>;
/** A soft pill, like the web's badges. */
export function Badge({ text, tone = 'neutral' }: { text: string; tone?: 'good' | 'warn' | 'bad' | 'neutral' }) {
  const bg = tone === 'good' ? color.goodBg : tone === 'warn' ? color.warnBg : tone === 'bad' ? color.badBg : color.alt;
  const fg = tone === 'good' ? color.goodFg : tone === 'warn' ? color.warnFg : tone === 'bad' ? color.badFg : color.ink;
  return <Text style={{ backgroundColor: bg, color: fg, fontFamily: font.semi, fontSize: 12, height: 24, lineHeight: 24, paddingHorizontal: 10, borderRadius: radius.pill, overflow: 'hidden' }}>{text}</Text>;
}
export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) { return <View style={[{ flexDirection: 'row', gap: space.s, flexWrap: 'wrap', alignItems: 'center' }, style]}>{children}</View>; }
/** Shows a query's loading, error or data. */
export function Load<T>({ q, children }: { q: Query<T>; children: (d: T) => ReactNode }) {
  if (q.loading && !q.data) return <ActivityIndicator style={{ margin: space.xl }} color={color.accent} />;
  if (q.error) return <View style={{ gap: space.s }}><ErrorText>{q.error}</ErrorText><Btn title="Try again" onPress={q.reload} /></View>;
  return q.data ? <>{children(q.data)}</> : null;
}
/** Nothing to show: a soft icon above a short line, so an empty page still looks finished. */
export const Empty = ({ children, icon = ICON.calendar }: { children: string; icon?: string }) => (
  <View style={s.empty}>
    <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: color.alt, alignItems: 'center', justifyContent: 'center' }}><Icon d={icon} size={26} tint={color.muted} /></View>
    <Text style={{ color: color.onBgSub, textAlign: 'center' }}>{children}</Text>
  </View>
);

/** The first letters of a name: "Utbah Ozair" is "UO". */
export const initials = (name: string): string => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** A screen's top, as a large title: a small line above, the title, and your initials on the right, which open your Account. With `back`, an arrow takes you home instead. */
export function Header({ kicker, title, sub, back }: { kicker?: string; title: string; sub?: string; back?: boolean }) {
  const { user } = useAuth();
  return (
    <View style={{ gap: 14, paddingTop: space.s }}>
      {back ? (
        <Pressable accessibilityRole="button" accessibilityLabel={tr('Back')} onPress={() => goTo('Home')} hitSlop={10} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' }}>
          <Icon d={ICON.left} size={20} tint={color.accent} /><Text style={{ color: color.accentText, fontFamily: font.semi, fontSize: 16 }}>{tr('Home')}</Text>
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, gap: 4 }}>
          {kicker ? <Text style={{ color: color.onBgSub, fontFamily: font.semi, fontSize: 13.5 }}>{kicker}</Text> : null}
          <Heading>{title}</Heading>
          {sub ? <Text style={{ color: color.onBgSub, fontSize: 15.5 }}>{sub}</Text> : null}
        </View>
        {!back && (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('Account')} onPress={() => goTo('Account')} style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center', marginTop: 4 }}>
            <Text style={{ fontFamily: font.semi, fontSize: 14.5, letterSpacing: 0.5, color: color.accentText }}>{initials(user?.fullName ?? '?')}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** A date as a small tile: weekday, day number, month. */
export function DateTile({ at, dark }: { at: When; dark?: boolean }) {
  const ink = dark ? '#F6F1E7' : color.ink;
  return (
    <View style={{ width: 62, paddingVertical: 8, borderRadius: 18, alignItems: 'center', backgroundColor: dark ? 'rgba(255,255,255,0.10)' : color.field }}>
      <Text style={{ fontSize: 11, fontFamily: font.semi, color: dark ? '#D9C9A8' : color.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>{fmtWeekday(at)}</Text>
      <Text style={{ fontFamily: font.displayBold, fontSize: 26, lineHeight: 30, color: ink }}>{fmtDayNum(at)}</Text>
      <Text style={{ fontSize: 11, fontFamily: font.semi, color: dark ? '#D9C9A8' : color.muted, textTransform: 'uppercase' }}>{fmtMonth(at)}</Text>
    </View>
  );
}

/** A round badge with the first letters of a name. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: color.accentInk, fontFamily: font.display, fontSize: size * 0.4 }}>{letters}</Text>
    </View>
  );
}

/** A bar split in parts, in order, over the width. */
export function Segments({ parts }: { parts: { n: number; tint: string }[] }) {
  const total = parts.reduce((a, p) => a + p.n, 0) || 1;
  return (
    <View style={{ flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', backgroundColor: color.field }}>
      {parts.filter((p) => p.n > 0).map((p, i) => <View key={i} style={{ flex: p.n / total, backgroundColor: p.tint }} />)}
    </View>
  );
}

/** One step of a form: a small numbered title over its controls. */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <View style={{ gap: space.m }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: color.pillOn, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: color.pillOnInk, fontFamily: font.semi, fontSize: 12.5 }}>{n}</Text></View>
        <Text style={{ fontFamily: font.display, fontSize: 18, letterSpacing: -0.3, color: color.onBg }}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

/** A choice shown as a card: a title, a line under it, and a round tick on the right. */
export function Option({ title, sub, on, onPress, right }: { title: string; sub?: string; on: boolean; onPress: () => void; right?: string }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, paddingHorizontal: 18, borderRadius: 28, backgroundColor: color.card, borderWidth: 1.5, borderColor: on ? color.ink : 'transparent' }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontFamily: font.semi, fontSize: 15.5 }}>{title}</Text>
        {sub ? <Text style={{ color: color.muted, fontSize: 13 }}>{sub}</Text> : null}
      </View>
      {right ? <Text style={{ fontFamily: font.semi, fontSize: 15 }}>{right}</Text> : null}
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? color.ink : color.fieldLine, alignItems: 'center', justifyContent: 'center' }}>
        {on && <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color.ink }} />}
      </View>
    </Pressable>
  );
}

const make = () => StyleSheet.create({
  btn: { borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 },
  btnBig: { height: 54 }, btnSmall: { height: 40, paddingHorizontal: 18 },
  card: { backgroundColor: color.card, borderRadius: 22, padding: 18, gap: space.s },
  cardTitle: { fontFamily: font.display, fontSize: 17, letterSpacing: -0.3 },
  sub: { color: color.muted, fontSize: 14 },
  h1: { fontFamily: font.displayBold, fontSize: 32, lineHeight: 38, letterSpacing: -0.8 },
  error: { color: color.danger, fontSize: 14 },
  label: { color: color.muted, fontFamily: font.semi, fontSize: 12 },
  input: { height: 52, borderWidth: 1, borderColor: color.line, borderRadius: radius.lg, backgroundColor: color.field, paddingHorizontal: 12, fontSize: 16, color: color.ink, fontFamily: font.body },
  empty: { alignItems: 'center', gap: space.m, padding: 32, borderWidth: 1, borderStyle: 'dashed', borderColor: color.fieldLine, borderRadius: 24 },
});
const s = make();
// The palette changed (light or dark): make the styles again from the new colours.
onScheme(() => { Object.assign(s, make()); });

/** A full screen for a task (reschedule, weekly plan): it fades in and grows a little, with the title. Swipe from the left edge to go back. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { top, bottom } = useSafeAreaInsets();
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.spring(t, { toValue: 1, useNativeDriver: true, damping: 18, stiffness: 190, mass: 0.9 }).start(); }, [t]);
  // Swipe back, as on an iPhone: a drag that starts at the left edge slides the screen away.
  const { width } = useWindowDimensions();
  const x = useRef(new Animated.Value(0)).current;
  const now = useRef({ onClose, width });
  now.current = { onClose, width };
  const settle = () => { Animated.spring(x, { toValue: 0, useNativeDriver: true, speed: 18, bounciness: 4 }).start(); };
  const swipe = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => g.x0 < 44 && g.dx > 10 && g.dx > Math.abs(g.dy) * 1.5,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, g.dx)),
    onPanResponderRelease: (_, g) => {
      if (g.dx < now.current.width * 0.3 && g.vx < 0.6) { settle(); return; }
      Animated.timing(x, { toValue: now.current.width, duration: 180, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => { now.current.onClose(); x.setValue(0); });
    },
    onPanResponderTerminate: settle,
  })).current;
  return (
    <Modal transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <Animated.View {...swipe.panHandlers} style={{ flex: 1, backgroundColor: color.bg, opacity: t, transform: [{ translateX: x }, { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }] }}>
        {/* No back button: swipe from the left edge (Android also has its own back button). */}
        <View style={{ paddingHorizontal: space.l, paddingTop: Math.max(top, 24) + 10, paddingBottom: 8 }}>
          <Text style={{ fontFamily: font.displayBold, fontSize: 26, letterSpacing: -0.7 }} numberOfLines={2}>{title}</Text>
        </View>
        {/* The keyboard lifts the form on both phones, so the field you type in is never hidden. */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: space.l, gap: space.l, paddingBottom: bottom + 48, width: '100%', maxWidth: 640, alignSelf: 'center' }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>{children}</ScrollView>
        </KeyboardAvoidingView>
      </Animated.View>
    </Modal>
  );
}

/** The screen after something is done (booked, cancelled, moved): a plain page, a tick that pops in, a title, the details, and one button. */
export function Success({ ok = true, title, sub, onDone, children }: { ok?: boolean; title: string; sub?: string; onDone: () => void; children?: ReactNode }) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.timing(t, { toValue: 1, duration: 420, delay: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, [t]);
  const rise = { opacity: t, transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }] };
  return (
    <Modal animationType="fade" statusBarTranslucent onRequestClose={onDone}>
      <View style={{ flex: 1, backgroundColor: color.bg }}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 28, gap: 22, width: '100%', maxWidth: 480, alignSelf: 'center' }} showsVerticalScrollIndicator={false}>
          <Mark ok={ok} />
          <Animated.View style={[{ gap: 6, alignItems: 'center' }, rise]}>
            <Text style={{ fontFamily: font.displayBold, fontSize: 30, letterSpacing: -0.9, textAlign: 'center' }}>{title}</Text>
            {sub ? <Text style={{ color: color.muted, fontSize: 16, textAlign: 'center', lineHeight: 23 }}>{sub}</Text> : null}
          </Animated.View>
          {children ? <Animated.View style={[{ gap: 8 }, rise]}>{children}</Animated.View> : null}
          <Animated.View style={rise}><Btn kind="primary" title={tr('Done')} onPress={onDone} /></Animated.View>
        </ScrollView>
      </View>
    </Modal>
  );
}

/** One line of a Success screen: a tick or cross, a title and a small note. */
export function ResultRow({ ok, title, note }: { ok: boolean; title: string; note?: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start', padding: 16, borderRadius: 22, backgroundColor: color.card }}>
      <Icon d={ok ? ICON.tick : ICON.close} size={20} tint={ok ? color.goodFg : color.badFg} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontFamily: font.semi, fontSize: 15.5 }}>{title}</Text>
        {note ? <Text style={{ color: ok ? color.muted : color.danger, fontSize: 13.5, lineHeight: 19 }}>{note}</Text> : null}
      </View>
    </View>
  );
}

/** A card in the middle of the screen: the page dims, the card fades in and grows a little. Tap outside to close. */
export function Popup({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => { Animated.spring(t, { toValue: 1, useNativeDriver: true, damping: 16, stiffness: 190, mass: 0.9 }).start(); }, [t]);
  const close = () => { Animated.timing(t, { toValue: 0, duration: 140, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(() => onClose()); };
  return (
    <Modal transparent animationType="none" statusBarTranslucent onRequestClose={close}>
      <Animated.View style={{ flex: 1, opacity: t, backgroundColor: 'rgba(10,14,12,0.55)' }}>
        <Pressable accessibilityLabel={tr('Close')} style={StyleSheet.absoluteFill} onPress={close} />
      </Animated.View>
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Animated.View style={{ width: '100%', maxWidth: 420, maxHeight: '86%', borderRadius: 32, backgroundColor: color.card, overflow: 'hidden', opacity: t, transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.88, 1] }) }, { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }}>
          <ScrollView contentContainerStyle={{ padding: 24, gap: 18 }} showsVerticalScrollIndicator={false} bounces={false}>{children}</ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

/** A round badge that pops in with a soft ring: a tick when all is well, a cross when not. */
export function Mark({ ok }: { ok: boolean }) {
  const pop = useRef(new Animated.Value(0)).current;
  const ring = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.sequence([Animated.delay(120), Animated.spring(pop, { toValue: 1, useNativeDriver: true, damping: 9, stiffness: 150 })]).start();
    const loop = Animated.loop(Animated.timing(ring, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [pop, ring]);
  // Solid colours with a white mark, so it reads well on the cream page and on the dark one.
  const fill = ok ? '#1F8F5F' : '#D64545';
  return (
    <View style={{ width: 104, height: 104, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' }}>
      <Animated.View style={{ position: 'absolute', width: 104, height: 104, borderRadius: 52, backgroundColor: fill, opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.28, 0] }), transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.75, 1.3] }) }] }} />
      <Animated.View style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: fill, alignItems: 'center', justifyContent: 'center', transform: [{ scale: pop }] }}>
        <Icon d={ok ? ICON.tick : ICON.close} size={42} tint="#FFFFFF" />
      </Animated.View>
    </View>
  );
}

/** A plain wrapper (the list fade-ins were removed so the app feels quick). Kept so screens can still group items. */
export function FadeIn({ children, style }: { delay?: number; children: ReactNode; style?: ViewStyle }) {
  return <View style={style}>{children}</View>;
}

/** A white card with a small title, for one part of a form. */
export function Block({ title, hint, delay, children }: { title: string; hint?: string; delay?: number; children: ReactNode }) {
  return (
    <FadeIn delay={delay}>
      <View style={{ backgroundColor: color.card, borderRadius: 26, padding: 18, gap: 14 }}>
        <View style={{ gap: 2 }}>
          <Text style={{ fontFamily: font.semi, fontSize: 16 }}>{title}</Text>
          {hint ? <Text style={{ color: color.muted, fontSize: 13.5 }}>{hint}</Text> : null}
        </View>
        {children}
      </View>
    </FadeIn>
  );
}

/** A labelled text box for forms: a small label above a soft rounded field. */
export function Field({ label, hint, ...p }: TextInputProps & { label: string; hint?: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: font.semi, fontSize: 14 }}>{label}</Text>
      <TextInput placeholderTextColor={color.muted} selectionColor={color.accent} {...p}
        style={[{ minHeight: 52, borderRadius: 18, paddingHorizontal: 16, fontSize: 16, color: color.ink, fontFamily: font.medium, backgroundColor: color.alt }, p.multiline ? { paddingTop: 14, minHeight: 84, textAlignVertical: 'top' } : null]} />
      {hint ? <Text style={{ color: color.muted, fontSize: 12.5 }}>{hint}</Text> : null}
    </View>
  );
}

/** "All" and one round chip for each rider, so a family can look at one rider or at everyone. Shown only when there is more than one rider. */
export function RiderFilter({ riders, value, onChange }: { riders: { id: string; fullName: string }[]; value: string; onChange: (id: string) => void }) {
  if (riders.length < 2) return null;
  const items = [{ id: 'all', fullName: 'All' }, ...riders];
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }} style={{ marginHorizontal: -20, flexGrow: 0 }}>
      {items.map((r) => {
        const on = value === r.id;
        return (
          <Pressable key={r.id} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChange(r.id)} style={{ height: 40, paddingHorizontal: 18, borderRadius: 999, justifyContent: 'center', backgroundColor: on ? color.pillOn : color.card }}>
            <Text style={{ color: on ? color.pillOnInk : color.ink, fontFamily: font.semi, fontSize: 14 }}>{r.id === 'all' ? tr('All') : r.fullName.split(' ')[0]}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
