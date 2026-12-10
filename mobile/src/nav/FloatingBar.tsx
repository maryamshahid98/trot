import { useEffect, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, ICON } from '../Icon';
import { tr } from '../i18n';
import { color, font, lift } from '../theme';
import { Text } from '../ui';

const LOOK: Record<string, { icon: string; label: string; main?: boolean }> = {
  Home: { icon: ICON.home, label: 'Home' },
  Bookings: { icon: ICON.calendar, label: 'Bookings' },
  Book: { icon: ICON.plus, label: 'Book', main: true },
  Packages: { icon: ICON.ticket, label: 'Packages' },
  Rides: { icon: ICON.horse, label: 'Rides' },
  Account: { icon: ICON.user, label: 'Account' },
};

/** iPhone with iOS 26 or later: the system's own liquid glass. Anything else (older iPhones, Android) gets the frosted blur. */
const LIQUID = isLiquidGlassAvailable();
const PAD = 6; // space at each end of the bar
const GAP = 3; // space between the bubble and its tab's edge
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** One tab: it swells a little under the finger. The glass bubble that marks the chosen tab is drawn by the bar. */
function Tab({ look, lit, onPress }: { look: { icon: string; label: string }; lit: boolean; onPress: () => void }) {
  const scale = useRef(new Animated.Value(1)).current;
  const to = (v: number) => Animated.spring(scale, { toValue: v, useNativeDriver: true, speed: 28, bounciness: 10 }).start();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tr(look.label)} accessibilityState={{ selected: lit }} onPress={onPress}
      onPressIn={() => to(1.14)} onPressOut={() => to(1)} style={{ flex: 1, height: 72 }}>
      <Animated.View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, transform: [{ scale }] }}>
        <Icon d={look.icon} size={23} tint={lit ? color.accent : color.muted} />
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontSize: 10.5, fontFamily: lit ? font.semi : font.medium, color: lit ? color.accentText : color.muted, maxWidth: '96%' }}>{tr(look.label)}</Text>
      </Animated.View>
    </Pressable>
  );
}

/** The raised main action. The glass bubble can sit under it like under any tab; the button is drawn above the glass so it always stays visible. */
function Plus({ look, onPress }: { look: { icon: string; label: string }; onPress: () => void }) {
  const k = useRef(new Animated.Value(1)).current;
  const to = (v: number) => Animated.spring(k, { toValue: v, useNativeDriver: true, speed: 30, bounciness: 8 }).start();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tr(look.label)} onPress={onPress} onPressIn={() => to(0.92)} onPressOut={() => to(1)}>
      <Animated.View style={[{ width: 50, height: 50, borderRadius: 25, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center', transform: [{ scale: k }] }, lift(0.9)]}>
        <Icon d={look.icon} size={24} tint={color.accentInk} />
      </Animated.View>
    </Pressable>
  );
}

/**
 * The bar that floats above the screen like a pane of glass: a small name under each icon, the chosen one in orange, and the main action raised in the middle.
 * One glass bubble sits under the chosen tab. Press the bar and slide your finger: the bubble follows it, and the tab it lands on opens when you let go.
 */
export function FloatingBar({ state, navigation }: BottomTabBarProps) {
  const { bottom } = useSafeAreaInsets();
  const routes = state.routes.filter((r) => LOOK[r.name]);
  const count = routes.length;
  const chosen = Math.max(0, routes.findIndex((r) => state.routes[state.index]?.key === r.key));
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null); // the tab under the finger while sliding
  const slot = width > 0 ? (width - PAD * 2) / count : 0;

  const x = useRef(new Animated.Value(0)).current;
  const grow = useRef(new Animated.Value(1)).current;
  const row = useRef<ComponentRef<typeof View>>(null);
  // The newest values, for the touch handlers (which are made once).
  const now = useRef({ slot, count, chosen, routes, navigation, left: 0, over: -1, sliding: false, main: [] as boolean[] });
  now.current = { ...now.current, slot, count, chosen, routes, navigation, main: routes.map((r) => !!LOOK[r.name]?.main) };

  const settle = (index: number) => {
    const n = now.current;
    Animated.spring(x, { toValue: PAD + index * n.slot, useNativeDriver: true, speed: 18, bounciness: 7 }).start();
    Animated.spring(grow, { toValue: 1, useNativeDriver: true, speed: 20, bounciness: 8 }).start();
  };
  useEffect(() => { if (!now.current.sliding && slot > 0) settle(chosen); }, [chosen, slot]);

  const follow = (pageX: number) => {
    const n = now.current;
    if (n.slot <= 0) return;
    const at = clamp(pageX - n.left - PAD - n.slot / 2, 0, (n.count - 1) * n.slot);
    const index = clamp(Math.round(at / n.slot), 0, n.count - 1);
    x.setValue(PAD + at);
    if (index !== n.over) { n.over = index; setHover(index); }
  };
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderGrant: (_, g) => {
      now.current.sliding = true;
      row.current?.measureInWindow((left) => { now.current.left = left; follow(g.moveX || g.x0); });
      Animated.spring(grow, { toValue: 1.12, useNativeDriver: true, speed: 24, bounciness: 8 }).start();
    },
    onPanResponderMove: (_, g) => follow(g.moveX),
    onPanResponderRelease: () => {
      const n = now.current;
      const index = n.over >= 0 ? n.over : n.chosen;
      n.sliding = false; n.over = -1; setHover(null);
      settle(index);
      const target = n.routes[index];
      if (target && index !== n.chosen) n.navigation.navigate(target.name as never);
    },
    onPanResponderTerminate: () => { const n = now.current; n.sliding = false; n.over = -1; setHover(null); settle(n.chosen); },
  })).current;

  const lit = hover ?? chosen;
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 18, right: 18, bottom: Math.max(bottom, 10) + 6, alignItems: 'center' }}>
      <View style={[{ borderRadius: 32, width: '100%', maxWidth: 480 }, lift(1.6)]}>
        <View style={{ borderRadius: 32, borderWidth: LIQUID ? 0 : 1, borderColor: color.glassEdge, overflow: 'hidden' }}>
          {LIQUID
            ? <GlassView glassEffectStyle="regular" isInteractive style={StyleSheet.absoluteFill} />
            : <BlurView intensity={90} tint={color.glassTint} style={StyleSheet.absoluteFill} />}
          <View ref={row} onLayout={(e) => { setWidth(e.nativeEvent.layout.width); row.current?.measureInWindow((left) => { now.current.left = left; }); }}
            {...pan.panHandlers}
            style={{ backgroundColor: LIQUID ? 'transparent' : color.glass, flexDirection: 'row', alignItems: 'center', height: 72, paddingHorizontal: PAD }}>
            {slot > 0 && (
              <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 7, bottom: 7, left: GAP, width: slot - GAP * 2, borderRadius: 26, overflow: 'hidden', transform: [{ translateX: x }, { scale: grow }] }}>
                {LIQUID
                  ? <GlassView glassEffectStyle="clear" isInteractive style={StyleSheet.absoluteFill} />
                  : <View style={[StyleSheet.absoluteFill, { backgroundColor: color.glassTint === 'dark' ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.07)' }]} />}
              </Animated.View>
            )}
            {routes.map((r, i) => {
              const look = LOOK[r.name]!;
              const go = () => { if (i !== chosen) navigation.navigate(r.name as never); };
              if (look.main) {
                return (
                  <View key={r.key} style={{ flex: 1, height: 72, alignItems: 'center', justifyContent: 'center', zIndex: 2 }}>
                    <Plus look={look} onPress={go} />
                  </View>
                );
              }
              return <Tab key={r.key} look={look} lit={i === lit} onPress={go} />;
            })}
          </View>
        </View>
      </View>
    </View>
  );
}
