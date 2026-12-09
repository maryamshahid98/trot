import { waiting } from './Riders';
import { useEffect, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { Animated, Easing, Pressable, RefreshControl, ScrollView, useWindowDimensions, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useAuth } from '../auth';
import { isUpcoming, untilText } from '../bookingState';
import { fmtDay, fmtTime, money } from '../format';
import { Icon, ICON } from '../Icon';
import { goTo } from '../nav/ref';
import { tr } from '../i18n';
import { color, font, PAGE } from '../theme';
import type { Booking, Mine, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { Header, Load, Notice, Text } from '../ui';

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

/** The first screen: the next ride, then the rides you can book. */
export function Home() {
  const { width } = useWindowDimensions();
  // A phone scrolls its rides sideways; a tablet shows them as a grid of three.
  const wide = width >= 700;
  const cardW = wide ? (Math.min(width, 640) - 40 - 24) / 3 : Math.max(136, Math.min(176, (width - 40) / 2.2));
  const { user, branch } = useAuth();
  const q = useQuery<{ bookings: Booking[] }>('/bookings/mine');
  const types = useQuery<{ rideTypes: RideType[] }>(branch ? `/ride-types${qs({ branchId: branch.id })}` : null);
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine');
  const [now] = useState(() => Date.now());
  const first = user?.fullName?.split(' ')[0] ?? '';
  const upcoming = (q.data?.bookings ?? []).filter((b) => isUpcoming(b, now)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  // Everyone in the family who rides at the very next time, so two riders at the same hour share one card.
  const nextAll = upcoming.filter((b) => b.startsAt === upcoming[0]?.startsAt);
  const next = nextAll[0];
  const rides = (types.data?.rideTypes ?? []).filter((t) => t.active && !t.ownPackageOnly);
  const reload = () => { q.reload(); types.reload(); riders.reload(); };
  return (
    <ScrollView contentContainerStyle={PAGE} refreshControl={<RefreshControl refreshing={q.loading} onRefresh={reload} />} showsVerticalScrollIndicator={false}>
      <Header kicker={tr(greeting())} title={first ? `${tr('Hello')}, ${first}` : tr('Welcome')} />
      {(riders.data?.riders ?? []).filter(waiting).map((r) => <Notice key={r.id} tone="warn" title={`${r.fullName}: ${tr('waiting for the club to approve')}`}>{tr('Booking opens as soon as the club has checked the details.')}</Notice>)}
      <Load q={q}>{() => next ? <NextRides all={nextAll} now={now} /> : (
        <View style={{ backgroundColor: color.heroA, borderRadius: 28, padding: 24, gap: 14 }}>
          <Text style={{ fontFamily: font.displayBold, fontSize: 24, lineHeight: 30, color: '#FFFFFF' }}>{tr('No ride booked yet')}</Text>
          <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 15 }}>{tr('Pick a day and a time, and we will keep a horse for you.')}</Text>
          <Pressable accessibilityRole="button" onPress={() => goTo('Book')} style={{ alignSelf: 'flex-start', height: 46, paddingHorizontal: 22, borderRadius: 23, backgroundColor: color.accent, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon d={ICON.plus} size={18} tint="#FFFFFF" /><Text style={{ color: '#FFFFFF', fontFamily: font.semi, fontSize: 15 }}>{tr('Book a ride')}</Text>
          </Pressable>
        </View>
      )}</Load>

      {rides.length > 0 && (
        <View style={{ gap: 12 }}>
          <Text style={{ fontFamily: font.display, fontSize: 20, letterSpacing: -0.4, color: color.onBg }}>{tr('Book a ride')}</Text>
          {wide
            ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {rides.map((t) => (
              <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={t.name} onPress={() => goTo('Book', { typeId: t.id })} style={{ width: cardW, borderRadius: 26, padding: 16, gap: 18, backgroundColor: color.card }}>
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: color.alt, alignItems: 'center', justifyContent: 'center' }}><Icon d={ICON.horse} size={20} tint={color.accent} /></View>
                <View style={{ gap: 3 }}>
                  <Text style={{ fontFamily: font.display, fontSize: 16.5, lineHeight: 21, letterSpacing: -0.3 }} numberOfLines={2}>{t.name}</Text>
                  <Text style={{ color: color.muted, fontSize: 13 }}>{t.durationMinutes} min · {money(t.finalPriceMinor, branch?.currency)}</Text>
                </View>
              </Pressable>
            ))}
            </View>
            : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingHorizontal: 20 }} style={{ marginHorizontal: -20 }}>
            {rides.map((t) => (
              <Pressable key={t.id} accessibilityRole="button" accessibilityLabel={t.name} onPress={() => goTo('Book', { typeId: t.id })} style={{ width: cardW, borderRadius: 26, padding: 16, gap: 18, backgroundColor: color.card }}>
                <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: color.alt, alignItems: 'center', justifyContent: 'center' }}><Icon d={ICON.horse} size={20} tint={color.accent} /></View>
                <View style={{ gap: 3 }}>
                  <Text style={{ fontFamily: font.display, fontSize: 16.5, lineHeight: 21, letterSpacing: -0.3 }} numberOfLines={2}>{t.name}</Text>
                  <Text style={{ color: color.muted, fontSize: 13 }}>{t.durationMinutes} min · {money(t.finalPriceMinor, branch?.currency)}</Text>
                </View>
              </Pressable>
            ))}
            </ScrollView>}
        </View>
      )}
    </ScrollView>
  );
}

/** The next ride, or, when several riders ride at the same time, one card each that slides to the next by itself every few seconds (and can be swiped). */
function NextRides({ all, now }: { all: Booking[]; now: number }) {
  const [w, setW] = useState(0);
  const [i, setI] = useState(0);
  const scroller = useRef<ComponentRef<typeof Animated.ScrollView>>(null);
  const x = useRef(new Animated.Value(0)).current;      // where the row is, from the scroll itself
  const glide = useRef(new Animated.Value(0)).current;  // drives the automatic slide, slowly and eased
  const touched = useRef(0);
  const at = useRef(0);
  const many = all.length > 1;
  useEffect(() => {
    const id = glide.addListener(({ value }) => scroller.current?.scrollTo({ x: value, animated: false }));
    return () => glide.removeListener(id);
  }, [glide]);
  useEffect(() => {
    if (!many || !w) return;
    const id = setInterval(() => {
      if (Date.now() - touched.current < 7000) return; // someone is swiping: leave it
      const nxt = (at.current + 1) % all.length;
      glide.setValue(at.current * w);
      Animated.timing(glide, { toValue: nxt * w, duration: nxt === 0 ? 950 : 750, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }).start();
      at.current = nxt; setI(nxt);
    }, 4600);
    return () => clearInterval(id);
  }, [many, w, all.length, glide]);
  return (
    <View style={{ gap: 12 }} onLayout={(e) => setW(Math.round(e.nativeEvent.layout.width))}>
      {many && w > 0 ? (
        <Animated.ScrollView ref={scroller} horizontal pagingEnabled showsHorizontalScrollIndicator={false} decelerationRate="fast" scrollEventThrottle={16}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { x } } }], { useNativeDriver: true })}
          onScrollBeginDrag={() => { touched.current = Date.now(); glide.stopAnimation(); }}
          onMomentumScrollEnd={(e) => { const n = Math.round(e.nativeEvent.contentOffset.x / w); at.current = n; setI(n); }}>
          {all.map((b, n) => (
            <Animated.View key={b.id} style={{ width: w, opacity: x.interpolate({ inputRange: [(n - 1) * w, n * w, (n + 1) * w], outputRange: [0.5, 1, 0.5], extrapolate: 'clamp' }), transform: [{ scale: x.interpolate({ inputRange: [(n - 1) * w, n * w, (n + 1) * w], outputRange: [0.94, 1, 0.94], extrapolate: 'clamp' }) }] }}>
              <Hero b={b} now={now} count={all.length} />
            </Animated.View>
          ))}
        </Animated.ScrollView>
      ) : <Hero b={all[0]!} now={now} count={1} />}
      {many && (
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
          {all.map((b, n) => <View key={b.id} style={{ height: 7, width: n === i ? 22 : 7, borderRadius: 4, backgroundColor: n === i ? color.accent : color.line }} />)}
        </View>
      )}
    </View>
  );
}

function Hero({ b, now, count }: { b: Booking; now: number; count: number }) {
  return (
    <Pressable accessibilityRole="button" onPress={() => goTo('Bookings')}>
      <LinearGradient colors={[color.heroA, color.heroB]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: 28, padding: 22, gap: 18, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ height: 30, paddingHorizontal: 14, borderRadius: 15, backgroundColor: 'rgba(255,255,255,0.16)', justifyContent: 'center' }}>
            <Text style={{ color: '#FFFFFF', fontFamily: font.semi, fontSize: 12.5, letterSpacing: 0.4 }}>{count > 1 ? tr('NEXT RIDES') : tr('NEXT RIDE')}</Text>
          </View>
          <Text style={{ color: '#F0B493', fontFamily: font.semi, fontSize: 14 }}>{tr(untilText(b.startsAt, now))}</Text>
        </View>
        <View style={{ gap: 4 }}>
          <Text style={{ fontFamily: font.displayBold, fontSize: 56, lineHeight: 60, letterSpacing: -2, color: '#FFFFFF' }}>{fmtTime(b.startsAt)}</Text>
          <Text style={{ color: 'rgba(255,255,255,0.72)', fontFamily: font.semi, fontSize: 15 }}>{fmtDay(b.startsAt)}</Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: font.display, fontSize: 21, letterSpacing: -0.3, color: '#FFFFFF' }}>{b.rideType}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <Meta icon={ICON.user} text={b.riderName} />
            {b.arenaName ? <Meta icon={ICON.pin} text={b.arenaName} /> : null}
            <Meta icon={ICON.clock} text={`${fmtTime(b.startsAt)}–${fmtTime(b.endsAt)}`} />
          </View>
        </View>
      </LinearGradient>
    </Pressable>
  );
}

const Meta = ({ icon, text }: { icon: string; text: string }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><Icon d={icon} size={15} tint="rgba(255,255,255,0.72)" /><Text style={{ color: 'rgba(255,255,255,0.88)', fontSize: 13.5 }}>{text}</Text></View>
);
