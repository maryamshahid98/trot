import { Pressable, View } from 'react-native';
import { tr } from './i18n';
import { Icon, ICON } from './Icon';
import { dayStartIso, fmtDate, todayLocal } from './format';
import { color, font, space } from './theme';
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

/** One month at a time, with arrows either side of its name. A day with free times has a small dot; the chosen day is filled. */
export function Months({ offset, onOffset, info, onPick, lastDay }: { offset: number; onOffset: (n: number) => void; info: (date: string) => DayInfo; onPick?: (date: string) => void; lastDay?: string | null }) {
  const lastMonth = lastDay ? monthsFromNow(lastDay) : Infinity;
  const m = monthStart(offset);
  const days = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = (m.getUTCDay() + 6) % 7;
  const cells: (number | null)[] = [...Array.from({ length: lead }, () => null), ...Array.from({ length: days }, (_, x) => x + 1)];
  return (
    <View style={{ gap: space.m }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Arrow label="Previous month" icon={ICON.left} disabled={offset <= 0} onPress={() => onOffset(offset - 1)} />
        <Text style={{ fontFamily: font.display, fontSize: 17, letterSpacing: -0.3 }}>{m.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</Text>
        <Arrow label="Next month" icon={ICON.right} disabled={offset >= lastMonth} onPress={() => onOffset(offset + 1)} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
        {HEADS.map((h) => <View key={h} style={{ width: '14.2857%', alignItems: 'center', paddingBottom: 8 }}><Text style={{ color: color.muted, fontSize: 11.5, fontFamily: font.semi, textTransform: 'uppercase', letterSpacing: 0.5 }}>{tr(h).slice(0, 2)}</Text></View>)}
        {cells.map((n, x) => {
          if (n === null) return <View key={`g${x}`} style={{ width: '14.2857%', height: 50 }} />;
          const date = dayText(new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth(), n)));
          const d = info(date);
          const on = !!d.on;
          const word = typeof d.badge === 'string';
          const free = d.badge !== undefined && !d.disabled && !word;
          return (
            <View key={date} style={{ width: '14.2857%', height: 50, alignItems: 'center', justifyContent: 'center' }}>
              <Pressable disabled={d.disabled} onPress={() => onPick?.(date)} accessibilityRole="button" accessibilityLabel={d.label} accessibilityState={{ selected: on, disabled: d.disabled }}
                style={{ width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? color.pillOn : 'transparent', borderWidth: d.marked && !on ? 1.5 : 0, borderColor: color.accent }}>
                <Text style={{ fontSize: word ? 13.5 : 15.5, lineHeight: word ? 16 : undefined, fontFamily: free || on || word ? font.semi : font.body, color: on ? color.pillOnInk : d.disabled ? color.fieldLine : color.ink }}>{n}</Text>
                {word && <Text style={{ fontSize: 10, lineHeight: 12, fontFamily: font.semi, color: on ? color.pillOnInk : d.tone === 'few' ? color.warnFg : color.goodFg }}>{d.badge}</Text>}
                {free && <View style={{ position: 'absolute', bottom: 4, width: 4, height: 4, borderRadius: 2, backgroundColor: on ? color.pillOnInk : d.tone === 'few' ? color.accent : color.primary }} />}
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}
function Arrow({ icon, label, disabled, onPress }: { icon: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: color.alt, opacity: disabled ? 0.35 : 1 }}>
      <Icon d={icon} size={18} />
    </Pressable>
  );
}
export const dayLabel = (date: string) => fmtDate(dayStartIso(date));
