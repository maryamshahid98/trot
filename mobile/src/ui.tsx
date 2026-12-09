import type { ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text as RNText, TextInput, View } from 'react-native';
import type { TextInputProps, TextProps, ViewStyle } from 'react-native';
import { fmtDayNum, fmtMonth, fmtWeekday } from './format';
import type { When } from './format';
import { Icon, ICON } from './Icon';
import { color, font, onScheme, radius, space } from './theme';
import type { Query } from './useQuery';

/** Text in the app's own font and colour. Use this instead of react-native's Text. */
export const Text = ({ style, ...p }: TextProps) => <RNText {...p} style={[{ fontFamily: font.body, color: color.ink }, style]} />;

/** Pill buttons as on the web: the one main action is coral with Fraunces type, the rest are white with a hairline edge. */
export function Btn({ title, onPress, kind = 'plain', disabled, small, onDark }: { title: string; onPress: () => void; kind?: 'primary' | 'danger' | 'plain' | 'dark'; disabled?: boolean; small?: boolean; onDark?: boolean }) {
  const bg = kind === 'primary' ? color.accent : kind === 'dark' ? color.pillOn : onDark ? '#F6F1E7' : color.card;
  const fg = kind === 'primary' ? color.accentInk : kind === 'dark' ? color.pillOnInk : kind === 'danger' ? (onDark ? '#FF8A80' : color.danger) : onDark ? '#1B1A17' : color.ink;
  const edge = kind === 'primary' ? color.accent : kind === 'dark' ? color.pillOn : kind === 'danger' ? (onDark ? '#FF8A80' : color.danger) : onDark ? '#F6F1E7' : color.line;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} disabled={disabled} onPress={onPress}
      style={[s.btn, small ? s.btnSmall : s.btnBig, { backgroundColor: kind === 'danger' ? 'transparent' : bg, borderColor: edge, opacity: disabled ? 0.45 : 1 }]}>
      <Text style={{ color: fg, fontFamily: kind === 'primary' ? font.display : font.semi, fontSize: small ? 13 : kind === 'primary' ? 15 : 14 }}>{title}</Text>
    </Pressable>
  );
}
/** A choosing pill (a tab, a ride type, a date): dark when chosen. */
export function Pill({ text, on, onPress }: { text: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={{ height: 38, paddingHorizontal: 18, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: on ? color.pillOn : color.card, borderWidth: 1, borderColor: on ? color.pillOn : color.line }}>
      <Text style={{ color: on ? color.pillOnInk : color.ink, fontFamily: font.semi, fontSize: 14 }}>{text}</Text>
    </Pressable>
  );
}
export const Card = ({ title, children }: { title?: string; children: ReactNode }) => (
  <View style={s.card}>{title ? <Text style={s.cardTitle}>{title}</Text> : null}{children}</View>
);
export const Sub = ({ children, style }: { children: ReactNode; style?: object }) => <Text style={[s.sub, style]}>{children}</Text>;
export const Heading = ({ children }: { children: ReactNode }) => <Text style={s.h1}>{children}</Text>;
export const ErrorText = ({ children }: { children?: string | null }) => (children ? <Text accessibilityRole="alert" style={s.error}>{children}</Text> : null);
/** A soft pill, like the web's badges. */
export function Badge({ text, tone = 'neutral' }: { text: string; tone?: 'good' | 'warn' | 'bad' | 'neutral' }) {
  const bg = tone === 'good' ? color.goodBg : tone === 'warn' ? color.warnBg : tone === 'bad' ? color.badBg : color.alt;
  const fg = tone === 'good' ? color.goodFg : tone === 'warn' ? color.warnFg : tone === 'bad' ? color.badFg : color.ink;
  return <Text style={{ backgroundColor: bg, color: fg, fontFamily: font.semi, fontSize: 12, height: 24, lineHeight: 24, paddingHorizontal: 10, borderRadius: radius.pill, overflow: 'hidden' }}>{text}</Text>;
}
export const Field = (p: TextInputProps & { label: string }) => (
  <View style={{ gap: 6 }}><Text style={s.label}>{p.label}</Text><TextInput placeholderTextColor={color.muted} autoCapitalize="none" {...p} style={s.input} /></View>
);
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
    <Text style={{ color: color.muted, textAlign: 'center' }}>{children}</Text>
  </View>
);

/** A screen's top: a small line above the big title, like a greeting. */
export const Header = ({ kicker, title }: { kicker?: string; title: string }) => (
  <View style={{ gap: 2, paddingTop: space.s, paddingBottom: space.xs }}>
    {kicker ? <Text style={{ color: color.accent, fontFamily: font.semi, fontSize: 13, letterSpacing: 0.4, textTransform: 'uppercase' }}>{kicker}</Text> : null}
    <Heading>{title}</Heading>
  </View>
);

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

/** One step of a form: a numbered title over its controls, in a card. */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <View style={s.card}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s, marginBottom: 4 }}>
        <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: color.pillOn, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: color.pillOnInk, fontFamily: font.semi, fontSize: 13 }}>{n}</Text></View>
        <Text style={s.cardTitle}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

const make = () => StyleSheet.create({
  btn: { borderWidth: 1, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  btnBig: { height: 48 }, btnSmall: { height: 34, paddingHorizontal: 14 },
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: 22, gap: space.s },
  cardTitle: { fontFamily: font.display, fontSize: 17, letterSpacing: -0.3 },
  sub: { color: color.muted, fontSize: 14 },
  h1: { fontFamily: font.displayBold, fontSize: 30, lineHeight: 36, letterSpacing: -0.5 },
  error: { color: color.danger, fontSize: 14 },
  label: { color: color.muted, fontFamily: font.semi, fontSize: 12 },
  input: { height: 48, borderWidth: 1, borderColor: color.fieldLine, borderRadius: radius.md, backgroundColor: color.field, paddingHorizontal: 12, fontSize: 16, color: color.ink, fontFamily: font.body },
  empty: { alignItems: 'center', gap: space.m, padding: 32, borderWidth: 1, borderStyle: 'dashed', borderColor: color.line, borderRadius: 24 },
});
const s = make();
// The palette changed (light or dark): make the styles again from the new colours.
onScheme(() => { Object.assign(s, make()); });

/** A full-screen sheet for a task (cancel, reschedule, weekly plan). */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <ScrollView style={{ backgroundColor: color.bg }} contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Heading>{title}</Heading>{children}
      </ScrollView>
    </Modal>
  );
}
