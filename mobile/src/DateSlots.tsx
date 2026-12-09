import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Months, dayLabel, monthEndText, monthStartText } from './Calendar';
import { fmtTime, todayLocal } from './format';
import { tr } from './i18n';
import { Icon, ICON } from './Icon';
import { color, font, space } from './theme';
import type { Free } from './types';
import { qs, useQuery } from './useQuery';
import { Load, Notice, Sub, Text } from './ui';

/** From this many free times a date is shown as having plenty. */
const PLENTY = 4;
interface Ask { branchId: string; rideTypeId: string; riderId: string; hideSlotId?: string }
const times = (q: Ask, from: string, to: string) => `/availability${qs({ branchId: q.branchId, rideTypeId: q.rideTypeId, riderId: q.riderId, from, to })}`;

/** The calendar that opens from the date field: how many times are free on each date (green: several, orange: a few). */
function Dropdown({ ask, day, picked, onPick, ahead }: { ask: Ask; day: string | null; picked: Free[]; onPick: (date: string) => void; ahead?: string | null }) {
  const [offset, setOffset] = useState(0);
  const from = offset === 0 ? todayLocal() : monthStartText(offset);
  const q = useQuery<{ times: Free[]; lastDay?: string | null }>(times(ask, from, monthEndText(offset)));
  const count = new Map<string, number>();
  for (const t of q.data?.times ?? []) if (t.id !== ask.hideSlotId) count.set(t.date, (count.get(t.date) ?? 0) + 1);
  return (
    <View style={{ backgroundColor: color.card, borderRadius: 26, padding: 18, gap: space.m }}>
      <Load q={q}>{(d) => (d.times.length
        ? <Sub>{tr('A dot under a day means there are free times.')}</Sub>
        : <Sub>{tr('No times are free in this month. Please try the next month, or contact the club.')}</Sub>)}</Load>
      <Months offset={offset} onOffset={setOffset} onPick={onPick} lastDay={q.data?.lastDay ?? ahead} info={(date) => {
        const n = count.get(date) ?? 0;
        return { badge: n || undefined, tone: n >= PLENTY ? 'many' : 'few', disabled: !n, on: day === date, marked: picked.some((s) => s.date === date), label: `${dayLabel(date)}: ${n} ${n === 1 ? 'free time' : 'free times'}` };
      }} />
    </View>
  );
}

/**
 * The date field of a booking: it opens a two-month calendar, and the free times of the chosen date are listed under it.
 * Times ticked on other dates stay chosen. The server works the free times out from opening times, capacity, coaches and horses.
 * With `single`, choosing a time replaces the one chosen before (used to move a booking).
 */
export function DateSlots({ ask, picked, onToggle, single }: { ask: Ask; picked: Free[]; onToggle: (s: Free) => void; single?: boolean }) {
  const [open, setOpen] = useState(true);
  const [day, setDay] = useState<string | null>(null);
  const q = useQuery<{ times: Free[] }>(day ? times(ask, day, day) : null);
  // Asked at once, so a rider no arena of this ride takes is told before choosing a date.
  const now = useQuery<{ reason?: string | null; lastDay?: string | null }>(times(ask, todayLocal(), todayLocal()));
  if (now.data?.reason) return <Notice tone="warn" title={tr('Not available for this rider')}>{now.data.reason}</Notice>;
  return (
    <View style={{ gap: space.m }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)}
        style={{ height: 56, borderRadius: 20, backgroundColor: color.card, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 34, height: 34, borderRadius: 12, backgroundColor: color.alt, alignItems: 'center', justifyContent: 'center' }}><Icon d={ICON.calendar} size={18} tint={color.accent} /></View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: color.muted, fontSize: 11.5, fontFamily: font.semi, textTransform: 'uppercase', letterSpacing: 0.6 }}>{tr('Date')}</Text>
          <Text style={{ fontSize: 15.5, fontFamily: font.semi }}>{day ? dayLabel(day) : tr('Choose a date')}</Text>
        </View>
        <Icon d={open ? ICON.close : ICON.right} size={18} tint={color.muted} />
      </Pressable>
      {open && <Dropdown ask={ask} day={day} picked={picked} ahead={now.data?.lastDay} onPick={(d) => { setDay(d); setOpen(false); }} />}
      {day && !open && (
        <Load q={q}>{(d) => {
          const list = d.times.filter((t) => t.id !== ask.hideSlotId);
          return (
            <View style={{ gap: space.m }}>
              <Text style={{ fontFamily: font.display, fontSize: 17, letterSpacing: -0.3, color: color.onBg }}>{tr('Available times')}</Text>
              {!list.length && <Sub style={{ color: color.onBgSub }}>{tr('No free slot on this date.')}</Sub>}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {list.map((t) => {
                  const on = picked.some((s) => s.id === t.id);
                  return (
                    <Pressable key={t.id} onPress={() => onToggle(t)} accessibilityRole={single ? 'radio' : 'checkbox'} accessibilityState={{ checked: on }}
                      style={{ width: '48%', borderRadius: 20, paddingVertical: 14, paddingHorizontal: 14, gap: 3, backgroundColor: on ? color.pillOn : color.card, borderWidth: 1.5, borderColor: on ? color.pillOn : 'transparent' }}>
                      <Text style={{ fontFamily: font.displayBold, fontSize: 20, letterSpacing: -0.5, color: on ? color.pillOnInk : color.ink }}>{fmtTime(t.startsAt)}</Text>
                      <Text style={{ fontSize: 12.5, color: on ? color.pillOnSub : color.muted }} numberOfLines={1}>{fmtTime(t.endsAt)} · {t.arenaName}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        }}</Load>
      )}
    </View>
  );
}
