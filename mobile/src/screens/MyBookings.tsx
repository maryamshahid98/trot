import { useState } from 'react';
import { tr } from '../i18n';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { BOOKING_STATUS, PAY_WITH, attendanceOf } from '../constants';
import { fmtDateTime, fmtDayNum, fmtMonth, fmtTime, fmtWeekday, label, money } from '../format';
import { isUpcoming } from '../bookingState';
import { DateSlots } from '../DateSlots';
import { PAGE, color, font } from '../theme';
import type { Booking, Free, Mine } from '../types';
import { useQuery } from '../useQuery';
import { Badge, Btn, Empty, ErrorText, FadeIn, Header, Load, Popup, RiderFilter, ResultRow, Row, Sheet, Sub, Success, Text } from '../ui';

/** One detail of a booking: a label on the left, the whole value on the right (it wraps; nothing is cut off). */
const Line = ({ name, value }: { name: string; value: string }) => (
  <View style={{ flexDirection: 'row', gap: 12, justifyContent: 'space-between' }}>
    <Text style={{ color: color.muted, fontSize: 14 }}>{name}</Text>
    <Text style={{ flex: 1, textAlign: 'right', fontSize: 14 }}>{value}</Text>
  </View>
);

export function MyBookings() {
  const { branch, user } = useAuth();
  const q = useQuery<{ bookings: Booking[] }>('/bookings/mine');
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine');
  const [who, setWho] = useState('all');
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming');
  const [shown, setShown] = useState(12);
  const [drop, setDrop] = useState<Booking | null>(null);
  const [move, setMove] = useState<Booking | null>(null);
  const [now] = useState(() => Date.now());
  const upcoming = (b: Booking) => isUpcoming(b, now);
  const changeable = (b: Booking) => b.status !== BOOKING_STATUS.CHECKED_IN && Date.parse(b.startsAt) > now;
  const paid = (b: Booking) => b.inReview ? tr('Nothing to pay until approved') : b.payWith === PAY_WITH.PACKAGE ? tr('Package') : b.receiptNumber ? `${tr('Paid')} · ${tr('receipt')} ${b.receiptNumber}` : !b.priceMinor ? tr('Free') : `${tr('Due')} ${money(b.priceMinor, branch?.currency)}`;

  return (
    <ScrollView contentContainerStyle={PAGE} refreshControl={<RefreshControl refreshing={q.loading} onRefresh={q.reload} />} showsVerticalScrollIndicator={false}>
      <Header kicker={`${tr('Hello')}, ${user?.fullName?.split(' ')[0] ?? ''}`} title={tr('My bookings')} />
      <RiderFilter riders={riders.data?.riders ?? []} value={who} onChange={setWho} />
      <View style={{ flexDirection: 'row', backgroundColor: color.alt, borderRadius: 999, padding: 4 }}>
        {(['upcoming', 'past'] as const).map((k) => (
          <Pressable key={k} accessibilityRole="button" accessibilityState={{ selected: when === k }} onPress={() => { setWhen(k); setShown(12); }}
            style={{ flex: 1, height: 40, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: when === k ? color.card : 'transparent' }}>
            <Text style={{ fontFamily: font.semi, fontSize: 14.5, color: when === k ? color.ink : color.muted }}>{k === 'upcoming' ? tr('Upcoming') : tr('Past')}</Text>
          </Pressable>
        ))}
      </View>
      <Load q={q}>{(d) => {
        const list = d.bookings.filter((b) => (who === 'all' || b.riderId === who) && (when === 'upcoming') === upcoming(b)).sort((a, b) => (when === 'upcoming' ? 1 : -1) * a.startsAt.localeCompare(b.startsAt));
        if (!list.length) return <Empty>{when === 'upcoming' ? tr('No upcoming bookings.') : tr('Nothing here yet.')}</Empty>;
        return <View style={{ gap: 14 }}>{list.slice(0, shown).map((b) => {
          const off = b.status === BOOKING_STATUS.CANCELLED || b.status === BOOKING_STATUS.NO_SHOW;
          const unpaid = b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT;
          const actions = when === 'upcoming' && changeable(b) && !b.inReview;
          return (
            <FadeIn key={b.id}><View style={{ backgroundColor: color.card, borderRadius: 26, padding: 18, gap: 14 }}>
              <View style={{ flexDirection: 'row', gap: 14 }}>
                <View style={{ width: 56, paddingVertical: 8, borderRadius: 18, backgroundColor: color.alt, alignItems: 'center' }}>
                  <Text style={{ fontSize: 10.5, fontFamily: font.semi, color: color.accent, textTransform: 'uppercase', letterSpacing: 0.6 }}>{fmtWeekday(b.startsAt)}</Text>
                  <Text style={{ fontFamily: font.displayBold, fontSize: 26, lineHeight: 30, letterSpacing: -0.5 }}>{fmtDayNum(b.startsAt)}</Text>
                  <Text style={{ fontSize: 10.5, color: color.muted, textTransform: 'uppercase', fontFamily: font.semi }}>{fmtMonth(b.startsAt)}</Text>
                </View>
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ fontFamily: font.display, fontSize: 18, lineHeight: 23, letterSpacing: -0.3 }}>{b.rideType}</Text>
                  <Text style={{ fontFamily: font.semi, fontSize: 15 }}>{fmtTime(b.startsAt)} – {fmtTime(b.endsAt)}</Text>
                  {b.arenaName ? <Text style={{ color: color.muted, fontSize: 14 }}>{b.arenaName}</Text> : null}
                </View>
              </View>
              <View style={{ gap: 6 }}>
                <Line name={tr('Rider')} value={b.riderName} />
                <Line name={tr('Booking')} value={b.number} />
                <Line name={tr('Payment')} value={paid(b)} />
              </View>
              <Row>
                <Badge text={label(b.status)} tone={off ? 'bad' : unpaid ? 'warn' : 'good'} />
                {attendanceOf(b) ? <Badge text={label(attendanceOf(b))} /> : null}
              </Row>
              {actions && (
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  {b.rideTypeId && <Btn small title={tr('Reschedule')} onPress={() => setMove(b)} />}
                  <Btn small kind="danger" title={tr('Cancel')} onPress={() => setDrop(b)} />
                </View>
              )}
            </View></FadeIn>
          );
        })}{list.length > shown && <Btn title={`${tr('Show more')} (${list.length - shown})`} onPress={() => setShown((n) => n + 12)} />}</View>;
      }}</Load>
      {drop && <CancelDialog booking={drop} onClose={() => setDrop(null)} onDone={() => { setDrop(null); q.reload(); }} />}
      {move && <MoveDialog booking={move} onClose={() => setMove(null)} onDone={() => { setMove(null); q.reload(); }} />}
    </ScrollView>
  );
}

function CancelDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (scope: 'one' | 'all') => {
    setBusy(true); setError(null);
    try { await post(`/bookings/${booking.id}/cancel`, { scope }); setBusy(false); setCancelled(true); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const note = booking.payWith === PAY_WITH.PACKAGE ? tr('Your ride goes back to your package.') : booking.receiptNumber ? null : tr('Nothing was paid, so there is nothing to refund.');
  if (cancelled) return <Success title={tr('Booking cancelled')} sub={note ?? undefined} onDone={onDone}><ResultRow ok title={booking.rideType} note={`${booking.riderName} · ${fmtDateTime(booking.startsAt)}`} /></Success>;
  return (
    <Popup onClose={onClose}>
      <Text style={{ fontFamily: font.displayBold, fontSize: 24, letterSpacing: -0.6, textAlign: 'center' }}>{tr('Cancel booking')}</Text>
      <Sub>{booking.riderName} · {booking.rideType} · {fmtDateTime(booking.startsAt)}</Sub>
      {note && <Sub>{note}</Sub>}
      <ErrorText>{error}</ErrorText>
      <Btn kind="danger" disabled={busy} title={booking.seriesId ? 'Cancel this date only' : 'Cancel booking'} onPress={() => void go('one')} />
      {booking.seriesId && <Btn kind="danger" disabled={busy} title={tr('Cancel all weekly dates')} onPress={() => void go('all')} />}
      <Btn title={tr('Keep booking')} onPress={onClose} />
    </Popup>
  );
}

function MoveDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const { branch } = useAuth();
  const [target, setTarget] = useState<Free | null>(null);
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setError(null);
    try { await post(`/slots/${target!.id}/moves`, { bookingId: booking.id }); setBusy(false); setMoved(true); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const rider: Mine = { id: booking.riderId, fullName: booking.riderName };
  if (moved) return <Success title={tr('Booking moved')} sub={target ? fmtDateTime(target.startsAt) : undefined} onDone={onDone}><ResultRow ok title={booking.rideType} note={booking.riderName} /></Success>;
  return (
    <Sheet title={tr('Reschedule')} onClose={onClose}>
      <Sub>{booking.riderName} · {booking.rideType} · now {fmtDateTime(booking.startsAt)}</Sub>
      {branch && booking.rideTypeId && <DateSlots single ask={{ branchId: branch.id, rideTypeId: booking.rideTypeId, riderId: rider.id }} picked={target ? [target] : []} onToggle={(s) => setTarget((t) => (t?.id === s.id ? null : s))} />}
      <ErrorText>{error}</ErrorText>
      <Btn kind="primary" disabled={!target || busy} title={tr('Move my booking')} onPress={() => void go()} />
      <Btn title={tr('Close')} onPress={onClose} />
    </Sheet>
  );
}
