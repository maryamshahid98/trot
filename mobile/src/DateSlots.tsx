import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { Months, dayLabel, monthEndText, monthStartText } from './Calendar';
import { fmtTime, todayLocal } from './format';
import { tr } from './i18n';
import { Icon, ICON } from './Icon';
import { color, font, radius, space } from './theme';
import type { Free } from './types';
import { qs, useQuery } from './useQuery';
import { Load, Sub, Text } from './ui';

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
    <View style={{ backgroundColor: color.field, borderRadius: 20, padding: space.l, gap: space.m }}>
      <Load q={q}>{(d) => (d.times.length
        ? <Sub>{tr('The figure is the number of free slots: green for several, orange for a few.')}</Sub>
        : <Sub>{tr('No free slot in these months. Check the opening times, coach and horses for this ride.')}</Sub>)}</Load>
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
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const q = useQuery<{ times: Free[] }>(day ? times(ask, day, day) : null);
  // Asked at once, so a rider no arena of this ride takes is told before choosing a date.
  const now = useQuery<{ reason?: string | null; lastDay?: string | null }>(times(ask, todayLocal(), todayLocal()));
  if (now.data?.reason) return <Sub style={{ color: color.danger }}>{now.data.reason}</Sub>;
  return (
    <View style={{ gap: space.m }}>
      <View style={{ gap: 6 }}>
        <Text style={{ color: color.muted, fontFamily: font.semi, fontSize: 12 }}>{tr('Date')} *</Text>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen((o) => !o)}
          style={{ height: 48, borderRadius: radius.md, borderWidth: 1, borderColor: color.fieldLine, backgroundColor: color.field, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 16 }}>{day ? dayLabel(day) : tr('Choose a date')}</Text>
          <Icon d={ICON.calendar} size={20} />
        </Pressable>
      </View>
      {open && <Dropdown ask={ask} day={day} picked={picked} ahead={now.data?.lastDay} onPick={(d) => { setDay(d); setOpen(false); }} />}
      {day && !open && (
        <Load q={q}>{(d) => {
          const list = d.times.filter((t) => t.id !== ask.hideSlotId);
          return (
            <View style={{ gap: space.s }}>
              <Text style={{ fontFamily: font.semi }}>{tr('Available slots')}</Text>
              {!list.length && <Sub>{tr('No free slot on this date.')}</Sub>}
              {list.map((t) => {
                const on = picked.some((s) => s.id === t.id);
                return (
                  <Pressable key={t.id} onPress={() => onToggle(t)} accessibilityRole={single ? 'radio' : 'checkbox'} accessibilityState={{ checked: on }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: space.m, backgroundColor: on ? color.pillOn : color.field, borderWidth: 1, borderColor: on ? color.pillOn : color.line, borderRadius: 20, padding: space.l }}>
                    <View style={{ width: 22, height: 22, borderRadius: single ? 11 : 6, borderWidth: 2, borderColor: on ? color.pillOnInk : color.fieldLine, alignItems: 'center', justifyContent: 'center' }}>
                      {on && <View style={{ width: 10, height: 10, borderRadius: single ? 5 : 2, backgroundColor: color.pillOnInk }} />}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: font.display, fontSize: 17, color: on ? color.pillOnInk : color.ink }}>{fmtTime(t.startsAt)}–{fmtTime(t.endsAt)}</Text>
                      <Sub style={on ? { color: color.pillOnSub } : undefined}>{[t.arenaName, t.coachName].filter(Boolean).join(' · ')}</Sub>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          );
        }}</Load>
      )}
    </View>
  );
}
