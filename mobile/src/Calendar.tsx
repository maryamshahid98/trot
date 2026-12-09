import { Pressable, View } from 'react-native';
import { tr } from './i18n';
import { dayStartIso, fmtDate, todayLocal } from './format';
import { color, font, radius, space } from './theme';
import { Text } from './ui';

const HEADS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthStart = (offset: number) => {
  const [y, m] = todayLocal().split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 + offset, 1));
};
export const dayText = (d: Date) => d.toISOString().slice(0, 10);
export const monthStartText = (offset: number) => dayText(monthStart(offset));
/** The last day of the month that is `offset` months from this one. */
export const monthEndText = (offset: number) => dayText(new Date(monthStart(offset + 1).getTime() - 86_400_000));
/** How many months after this one a date is. */
export const monthsFromNow = (date: string) => {
  const now = todayLocal();
  return (Number(date.slice(0, 4)) - Number(now.slice(0, 4))) * 12 + Number(date.slice(5, 7)) - Number(now.slice(5, 7));
};

/** What a date shows: a small figure under it, and whether it can be chosen. */
export interface DayInfo { badge?: string | number; tone?: 'many' | 'few'; disabled?: boolean; on?: boolean; marked?: boolean; still?: boolean; label: string }

/** One month at a time, with arrows either side of its name: two months stacked are too tall for a phone. */
export function Months({ offset, onOffset, info, onPick, lastDay }: { offset: number; onOffset: (n: number) => void; info: (date: string) => DayInfo; onPick?: (date: string) => void; lastDay?: string | null }) {
  const lastMonth = lastDay ? monthsFromNow(lastDay) : Infinity;
  const m = monthStart(offset);
  const days = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = (m.getUTCDay() + 6) % 7;
  const cells: (number | null)[] = [...Array.from({ length: lead }, () => null), ...Array.from({ length: days }, (_, x) => x + 1)];
  return (
    <View style={{ gap: space.s }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Arrow label="Previous month" text="‹" disabled={offset <= 0} onPress={() => onOffset(offset - 1)} />
        <Text style={{ fontFamily: font.display, fontSize: 18 }}>{m.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</Text>
        <Arrow label="Next month" text="›" disabled={offset >= lastMonth} onPress={() => onOffset(offset + 1)} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {HEADS.map((h) => <View key={h} style={{ width: '14.2857%', alignItems: 'center', paddingVertical: 6 }}><Text style={{ color: color.muted, fontSize: 12, fontFamily: font.semi }}>{tr(h).slice(0, 2)}</Text></View>)}
        {cells.map((n, x) => {
          if (n === null) return <View key={`g${x}`} style={{ width: '14.2857%', height: 58 }} />;
          const date = dayText(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), n)));
          const d = info(date);
          const dark = !!d.on;
          return (
            <View key={date} style={{ width: '14.2857%', height: 58, padding: 2 }}>
              <Pressable disabled={d.disabled} onPress={() => onPick?.(date)} accessibilityRole="button" accessibilityLabel={d.label} accessibilityState={{ selected: dark, disabled: d.disabled }}
                style={{ flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: dark ? color.pillOn : d.badge !== undefined ? color.field : 'transparent', borderWidth: d.marked ? 2 : 0, borderColor: color.accent }}>
                <Text style={{ fontSize: 16, fontFamily: font.semi, color: d.disabled ? color.fieldLine : dark ? color.pillOnInk : color.ink }}>{n}</Text>
                {d.badge !== undefined && <Text style={{ fontSize: 11, fontFamily: font.semi, color: dark ? color.pillOnInk : d.tone === 'few' ? color.warnFg : color.goodFg }}>{d.badge}</Text>}
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}
function Arrow({ text, label, disabled, onPress }: { text: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={{ width: 44, height: 44, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: color.card, borderWidth: 1, borderColor: color.line, opacity: disabled ? 0.35 : 1 }}>
      <Text style={{ fontSize: 20, lineHeight: 24 }}>{text}</Text>
    </Pressable>
  );
}
export const dayLabel = (date: string) => fmtDate(dayStartIso(date));
