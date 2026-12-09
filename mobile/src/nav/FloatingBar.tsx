import { Pressable, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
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

/** The bar that floats above the screen like a pane of frosted glass: a small name under each icon, the chosen one in orange, and the main action raised in the middle. */
export function FloatingBar({ state, navigation }: BottomTabBarProps) {
  const { bottom } = useSafeAreaInsets();
  const routes = state.routes.filter((r) => LOOK[r.name]);
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 18, right: 18, bottom: Math.max(bottom, 10) + 6, alignItems: 'center' }}>
      <View style={[{ borderRadius: 32, width: '100%', maxWidth: 480 }, lift(1.6)]}>
        <View style={{ borderRadius: 32, borderWidth: 1, borderColor: color.glassEdge, overflow: 'hidden' }}>
          <BlurView intensity={60} tint={color.glassTint} style={StyleSheet.absoluteFill} />
          <View style={{ backgroundColor: color.glass, flexDirection: 'row', alignItems: 'center', height: 72, paddingHorizontal: 6 }}>
            {routes.map((r) => {
              const look = LOOK[r.name]!;
              const focused = state.routes[state.index]?.key === r.key;
              const go = () => { if (!focused) navigation.navigate(r.name as never); };
              if (look.main) {
                return (
                  <View key={r.key} style={{ flex: 1, height: 72, alignItems: 'center', justifyContent: 'center' }}>
                    <Pressable accessibilityRole="button" accessibilityLabel={tr(look.label)} onPress={go}
                      style={[{ width: 50, height: 50, borderRadius: 25, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' }, lift(0.9)]}>
                      <Icon d={look.icon} size={24} tint={color.accentInk} />
                    </Pressable>
                  </View>
                );
              }
              const tint = focused ? color.accent : color.muted;
              return (
                <Pressable key={r.key} accessibilityRole="button" accessibilityLabel={tr(look.label)} accessibilityState={{ selected: focused }} onPress={go} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, height: 72 }}>
                  <Icon d={look.icon} size={23} tint={tint} />
                  <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{ fontSize: 10.5, fontFamily: focused ? font.semi : font.medium, color: focused ? color.accentText : color.muted, maxWidth: '96%' }}>{tr(look.label)}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </View>
  );
}
