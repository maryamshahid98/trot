import { useState } from 'react';
import { tr } from '../i18n';
import { RefreshControl, ScrollView, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { BOOKING_STATUS, PAY_WITH, attendanceOf } from '../constants';
import { fmtDateTime, fmtTime, label, money } from '../format';
import { DateSlots } from '../DateSlots';
import { color, font, radius, space } from '../theme';
import type { Booking, Free, Mine } from '../types';
import { useQuery } from '../useQuery';
import { Badge, Btn, DateTile, Empty, ErrorText, Header, Load, Pill, Row, Sheet, Sub, Text } from '../ui';

export function MyBookings() {
  const { branch, user } = useAuth();
  const q = useQuery<{ bookings: Booking[] }>('/bookings/mine');
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming');
  const [drop, setDrop] = useState<Booking | null>(null);
  const [move, setMove] = useState<Booking | null>(null);
  const [now] = useState(() => Date.now());
  const upcoming = (b: Booking) => Date.parse(b.endsAt) > now && (b.status === BOOKING_STATUS.CONFIRMED || b.status === BOOKING_STATUS.CHECKED_IN || (b.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT && (!b.holdExpiresAt || Date.parse(b.holdExpiresAt) > now)));
  const changeable = (b: Booking) => b.status !== BOOKING_STATUS.CHECKED_IN && Date.parse(b.startsAt) > now;
  const paid = (b: Booking) => b.inReview ? tr('Nothing to pay until approved') : b.payWith === PAY_WITH.PACKAGE ? tr('Package') : b.receiptNumber ? `${tr('Paid')} · ${tr('receipt')} ${b.receiptNumber}` : !b.priceMinor ? tr('Free') : `${tr('Due')} ${money(b.priceMinor, branch?.currency)}`;

  return (
    <ScrollView contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: 40 }} refreshControl={<RefreshControl refreshing={q.loading} onRefresh={q.reload} />}>
      <Header kicker={`${tr('Hello')}, ${user?.fullName?.split(' ')[0] ?? ''}`} title={tr('My bookings')} />
      <Row><Pill on={when === 'upcoming'} text={tr('Upcoming')} onPress={() => setWhen('upcoming')} /><Pill on={when === 'past'} text={tr('Past')} onPress={() => setWhen('past')} /></Row>
      <Load q={q}>{(d) => {
        const list = d.bookings.filter((b) => (when === 'upcoming') === upcoming(b)).sort((a, b) => (when === 'upcoming' ? 1 : -1) * a.startsAt.localeCompare(b.startsAt));
        if (!list.length) return <Empty>{when === 'upcoming' ? tr('No upcoming bookings.') : tr('Nothing here yet.')}</Empty>;
        return <>{list.map((b, i) => {
          const next = when === 'upcoming' && i === 0;
          const fg = next ? '#F6F1E7' : color.ink;
          const soft = next ? '#D9C9A8' : color.muted;
          return (
            <View key={b.id} style={{ backgroundColor: next ? color.rail : color.card, borderRadius: radius.card, padding: 18, gap: space.m }}>
              {next && <Text style={{ color: color.accent, fontFamily: font.semi, fontSize: 12, letterSpacing: 0.5, textTransform: 'uppercase' }}>{tr('Next ride')}</Text>}
              <View style={{ flexDirection: 'row', gap: space.l }}>
                <DateTile at={b.startsAt} dark={next} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: font.display, fontSize: 18, letterSpacing: -0.3, color: fg }}>{b.rideType}</Text>
                  <Text style={{ fontFamily: font.semi, color: fg }}>{fmtTime(b.startsAt)}–{fmtTime(b.endsAt)} · {b.riderName}</Text>
                  <Text style={{ color: soft, fontSize: 13 }}>{[b.arenaName, b.number].filter(Boolean).join(' · ')}</Text>
                </View>
              </View>
              <Row><Badge text={label(b.status)} tone={b.status === BOOKING_STATUS.CANCELLED ? 'bad' : 'good'} />{attendanceOf(b) && <Badge text={label(attendanceOf(b))} />}<Text style={{ color: soft, fontSize: 13 }}>{paid(b)}</Text></Row>
              {when === 'upcoming' && changeable(b) && !b.inReview && (
                <Row>{b.rideTypeId && <Btn small onDark={next} title={tr('Reschedule')} onPress={() => setMove(b)} />}<Btn small onDark={next} kind="danger" title={tr('Cancel')} onPress={() => setDrop(b)} /></Row>
              )}
            </View>
          );
        })}</>;
      }}</Load>
      {drop && <CancelDialog booking={drop} onClose={() => setDrop(null)} onDone={() => { setDrop(null); q.reload(); }} />}
      {move && <MoveDialog booking={move} onClose={() => setMove(null)} onDone={() => { setMove(null); q.reload(); }} />}
    </ScrollView>
  );
}

function CancelDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (scope: 'one' | 'all') => {
    setBusy(true); setError(null);
    try { await post(`/bookings/${booking.id}/cancel`, { scope }); onDone(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const note = booking.payWith === PAY_WITH.PACKAGE ? tr('Your ride goes back to your package.') : booking.receiptNumber ? null : tr('Nothing was paid, so there is nothing to refund.');
  return (
    <Sheet title={tr('Cancel booking')} onClose={onClose}>
      <Sub>{booking.riderName} · {booking.rideType} · {fmtDateTime(booking.startsAt)}</Sub>
      {note && <Sub>{note}</Sub>}
      <ErrorText>{error}</ErrorText>
      <Btn kind="danger" disabled={busy} title={booking.seriesId ? 'Cancel this date only' : 'Cancel booking'} onPress={() => void go('one')} />
      {booking.seriesId && <Btn kind="danger" disabled={busy} title={tr('Cancel all weekly dates')} onPress={() => void go('all')} />}
      <Btn title={tr('Keep booking')} onPress={onClose} />
    </Sheet>
  );
}

function MoveDialog({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const { branch } = useAuth();
  const [target, setTarget] = useState<Free | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setError(null);
    try { await post(`/slots/${target!.id}/moves`, { bookingId: booking.id }); onDone(); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const rider: Mine = { id: booking.riderId, fullName: booking.riderName };
  return (
    <Sheet title={tr('Reschedule')} onClose={onClose}>
      <Sub>{booking.riderName} · {booking.rideType} · now {fmtDateTime(booking.startsAt)}</Sub>
      <DateSlots single ask={{ branchId: branch!.id, rideTypeId: booking.rideTypeId!, riderId: rider.id }} picked={target ? [target] : []} onToggle={(s) => setTarget((t) => (t?.id === s.id ? null : s))} />
      <ErrorText>{error}</ErrorText>
      <Btn kind="primary" disabled={!target || busy} title={tr('Move my booking')} onPress={() => void go()} />
      <Btn title={tr('Close')} onPress={onClose} />
    </Sheet>
  );
}
