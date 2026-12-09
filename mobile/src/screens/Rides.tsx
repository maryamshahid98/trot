import { useState } from 'react';
import { tr } from '../i18n';
import { RefreshControl, ScrollView, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { BOOKING_STATUS, OCCURRENCE_STATUS, attendanceOf } from '../constants';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, todayLocal } from '../format';
import { PAGE, color, font, radius, space } from '../theme';
import type { Occurrence, RosterBooking } from '../types';
import { qs, useQuery } from '../useQuery';
import { Pressable } from 'react-native';
import { ICON } from '../Icon';
import { Avatar, Badge, Btn, Empty, ErrorText, Header, Load, Row, Sub, Text } from '../ui';

/** As on the website: a coach marks the day of the ride and the day after; check-in opens an hour before. */
const COACH_DAYS = 1;
const OPENS_BEFORE_MS = 60 * 60_000;
const MARKS = [{ value: 'present', text: 'Present' }, { value: 'late', text: 'Late' }, { value: 'absent', text: 'Absent' }] as const;

/** The coach's rides of a day, with each rider marked present, late or absent. */
export function Rides() {
  const { branch } = useAuth();
  const [day, setDay] = useState(todayLocal());
  const rides = useQuery<Occurrence[]>(branch ? `/schedule${qs({ branchId: branch.id, from: dayStartIso(day), to: dayEndIso(day), kind: 'ride' })}` : null);
  const closed = day < addDays(todayLocal(), -COACH_DAYS);
  return (
    <ScrollView contentContainerStyle={PAGE} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={rides.loading} onRefresh={rides.reload} />}>
      <Header kicker={day === todayLocal() ? tr('Today') : undefined} title={tr('My rides')} />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.card, borderRadius: radius.pill, padding: 6 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('‹ Before')} onPress={() => setDay(addDays(day, -1))} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: color.field, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 22, lineHeight: 26 }}>‹</Text></Pressable>
        <Text style={{ fontFamily: font.display, fontSize: 17 }}>{fmtDay(`${day}T12:00:00Z`)}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('After ›')} onPress={() => setDay(addDays(day, 1))} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: color.field, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 22, lineHeight: 26 }}>›</Text></Pressable>
      </View>
      {closed && <Sub style={{ color: color.onBgSub }}>{tr('Attendance for this day is closed. Ask a manager to change it.')}</Sub>}
      <Load q={rides}>{(list) => {
        const shown = list.filter((o) => o.status !== OCCURRENCE_STATUS.CANCELLED && o.status !== OCCURRENCE_STATUS.DRAFT).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
        return shown.length ? <>{shown.map((o) => <Ride key={o.id} ride={o} closed={closed || day > todayLocal()} />)}</> : <Empty icon={ICON.horse}>{tr('No rides on this day.')}</Empty>;
      }}</Load>
    </ScrollView>
  );
}

function Ride({ ride, closed }: { ride: Occurrence; closed: boolean }) {
  const roster = useQuery<{ bookings: RosterBooking[] }>(`/bookings${qs({ occurrenceId: ride.id })}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());
  const open = now >= Date.parse(ride.startsAt) - OPENS_BEFORE_MS;
  const started = now >= Date.parse(ride.startsAt);
  const mark = async (b: RosterBooking, attendance: string) => {
    setBusy(b.id); setError(null);
    try { await post(`/bookings/${b.id}/mark`, { attendance }); roster.reload(); } catch (e) { setError(errorText(e)); }
    setBusy(null);
  };
  const active = (d: { bookings: RosterBooking[] }) => d.bookings.filter((b) => b.status !== BOOKING_STATUS.CANCELLED);
  return (
    <View style={{ backgroundColor: color.card, borderRadius: radius.card, padding: 18, gap: space.m }}>
      <View style={{ flexDirection: 'row', gap: space.l, alignItems: 'center' }}>
        <View style={{ width: 70, paddingVertical: 10, borderRadius: 18, alignItems: 'center', backgroundColor: color.rail }}>
          <Text style={{ fontFamily: font.displayBold, fontSize: 20, color: '#F6F1E7' }}>{fmtTime(ride.startsAt)}</Text>
          <Text style={{ fontSize: 11, color: '#D9C9A8' }}>{fmtTime(ride.endsAt)}</Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontFamily: font.display, fontSize: 18, letterSpacing: -0.3 }}>{ride.title}</Text>
          <Sub>{[ride.arenaName, ride.coachName].filter(Boolean).join(' · ')}</Sub>
        </View>
        <Badge tone={ride.booked >= ride.capacity ? 'warn' : 'good'} text={`${ride.booked}/${ride.capacity}`} />
      </View>
      {!open && <Sub>{tr('Attendance opens an hour before the ride.')}</Sub>}
      <ErrorText>{error}</ErrorText>
      <Load q={roster}>{(d) => active(d).length === 0 ? <Sub>{tr('No riders booked.')}</Sub> : (
        <View style={{ gap: space.m }}>
          {active(d).map((b) => {
            const cur = attendanceOf(b);
            const unpaid = b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT;
            return (
              <View key={b.id} style={{ gap: space.s, backgroundColor: color.field, borderRadius: 20, padding: space.m }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
                  <Avatar name={b.riderName} size={36} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: font.semi }}>{b.riderName}</Text>
                    {unpaid && <Sub>{tr('payment not recorded')}</Sub>}
                  </View>
                </View>
                {b.inReview ? <Sub>{tr('Waiting for approval')}</Sub> : (
                  <Row>{MARKS.map((m) => <Btn key={m.value} small kind={cur === m.value ? 'primary' : 'plain'} title={tr(m.text)}
                    disabled={closed || busy === b.id || (m.value === 'absent' ? !started : !open || unpaid)} onPress={() => { if (cur !== m.value) void mark(b, m.value); }} />)}</Row>
                )}
              </View>
            );
          })}
        </View>
      )}</Load>
    </View>
  );
}
