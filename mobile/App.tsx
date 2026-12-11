import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ActivityIndicator, Animated, Easing, Pressable, Text as RNText, View } from 'react-native';
import { useFonts } from 'expo-font';
import { Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_800ExtraBold } from '@expo-google-fonts/fraunces';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { DefaultTheme, NavigationContainer } from '@react-navigation/native';
import type { InitialState } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { AuthProvider, useAuth } from './src/auth';
import { Account } from './src/screens/Account';
import { Book } from './src/screens/Book';
import { Login } from './src/screens/Login';
import { MyBookings } from './src/screens/MyBookings';
import { Packages } from './src/screens/Packages';
import { Rides } from './src/screens/Rides';
import { color, font } from './src/theme';
import { Backdrop } from './src/nav/Backdrop';
import { FloatingBar } from './src/nav/FloatingBar';
import { navRef } from './src/nav/ref';
import { Home } from './src/screens/Home';
import { ThemeProvider } from './src/themeContext';
import { tr } from './src/i18n';

import { LogoMark } from './src/Logo';
import { APP_NAME } from './src/config';

const Tab = createBottomTabNavigator();
/** One look for every tab: no header, a see-through scene over the soft background, and the floating glass bar in place of the usual one. */
const screenOptions = (top: number) => ({ headerShown: false, animation: 'shift' as const, freezeOnBlur: true, sceneStyle: { backgroundColor: 'transparent', paddingTop: top } });

function Customer() {
  const { top } = useSafeAreaInsets();
  return (
    <Tab.Navigator tabBar={(p) => <FloatingBar {...p} />} screenOptions={screenOptions(top)}>
      <Tab.Screen name="Home" component={Home} />
      <Tab.Screen name="Bookings" component={MyBookings} />
      <Tab.Screen name="Book" component={Book} />
      <Tab.Screen name="Packages" component={Packages} />
      <Tab.Screen name="Account" component={Account} />
    </Tab.Navigator>
  );
}
function Coach() {
  const { top } = useSafeAreaInsets();
  return (
    <Tab.Navigator tabBar={(p) => <FloatingBar {...p} />} screenOptions={screenOptions(top)}>
      <Tab.Screen name="Rides" component={Rides} />
      <Tab.Screen name="Account" component={Account} />
    </Tab.Navigator>
  );
}

const navTheme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: 'transparent' } };

/** Where the person was, so changing light/dark leaves them on the same screen. */
const place: { nav?: InitialState } = {};

/** Changing light/dark draws the app again. A veil of the old background fades away over it, so it reads as one smooth change. */
function ThemeFade({ scheme }: { scheme: string }) {
  const [veil, setVeil] = useState<string | null>(null);
  const last = useRef({ scheme, bg: color.bg });
  const see = useRef(new Animated.Value(0)).current;
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { scheme, bg: color.bg };
    if (before.scheme === scheme) return;
    see.setValue(1);
    setVeil(before.bg);
    Animated.timing(see, { toValue: 0, duration: 320, useNativeDriver: true }).start(() => setVeil(null));
  }, [scheme, see]);
  return veil ? <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: veil, opacity: see }} /> : null;
}

function Root() {
  const { ready, role } = useAuth();
  const [fontsReady] = useFonts({ Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_800ExtraBold, Inter_400Regular, Inter_500Medium, Inter_600SemiBold });
  if (!ready || !fontsReady) return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: color.bg }}><ActivityIndicator color={color.accent} /></View>;
  if (!role) { delete place.nav; return <Login />; }
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Backdrop />
      <NavigationContainer ref={navRef} theme={navTheme} initialState={place.nav} onStateChange={(st) => { place.nav = st; }}>
        {role === 'coach' ? <Coach /> : <Customer />}
      </NavigationContainer>
    </View>
  );
}

/** The start of the app: the mark pops in, the name rises under it, then the whole screen fades away. */
function Splash() {
  const [gone, setGone] = useState(false);
  const mark = useRef(new Animated.Value(0)).current;
  const word = useRef(new Animated.Value(0)).current;
  const out = useRef(new Animated.Value(1)).current;
  const [loaded] = useFonts({ Fraunces_800ExtraBold });
  useEffect(() => {
    if (!loaded) return;
    Animated.sequence([
      Animated.spring(mark, { toValue: 1, useNativeDriver: true, damping: 11, stiffness: 120 }),
      Animated.timing(word, { toValue: 1, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.delay(520),
      Animated.timing(out, { toValue: 0, duration: 420, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]).start(() => setGone(true));
  }, [loaded, mark, word, out]);
  if (gone) return null;
  return (
    <Animated.View pointerEvents="auto" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#0E3125', alignItems: 'center', justifyContent: 'center', gap: 18, opacity: out }}>
      <Animated.View style={{ opacity: mark, transform: [{ scale: mark.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }, { rotate: mark.interpolate({ inputRange: [0, 1], outputRange: ['-25deg', '0deg'] }) }] }}>
        <LogoMark size={88} />
      </Animated.View>
      {/* Drawn only once its font is in: measured with the phone's own font, the box is too narrow and the last letter is lost. */}
      {loaded && (
        <Animated.Text style={{ fontFamily: font.displayBold, fontSize: 34, letterSpacing: -1.2, paddingHorizontal: 4, color: '#FFFFFF', opacity: word, transform: [{ translateY: word.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}>
          {APP_NAME.toLowerCase()}<Animated.Text style={{ color: '#F0A27C' }}>.</Animated.Text>
        </Animated.Text>
      )}
    </Animated.View>
  );
}

/** If a screen ever fails to draw, the person sees a calm page with a button, not a closed app. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean; attempt: number }> {
  state = { failed: false, attempt: 0 };
  static getDerivedStateFromError() { return { failed: true }; }
  // The cause is written to the log, so a crash can be found and fixed.
  componentDidCatch(error: Error, info: { componentStack?: string | null }) { console.error('Screen failed to draw:', error, info.componentStack); }
  render() {
    // "Try again" draws the app from the start (a new key), so the same broken state is not kept.
    if (!this.state.failed) return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 14, backgroundColor: '#F6F1E7' }}>
        <RNText style={{ fontSize: 22, fontWeight: '700', color: '#1B1A17', textAlign: 'center' }}>{tr('Something went wrong')}</RNText>
        <RNText style={{ fontSize: 15, color: '#5E5A50', textAlign: 'center' }}>{tr('Please try again. If it keeps happening, tell the club.')}</RNText>
        <Pressable accessibilityRole="button" onPress={() => this.setState((st) => ({ failed: false, attempt: st.attempt + 1 }))} style={{ height: 50, paddingHorizontal: 28, borderRadius: 25, backgroundColor: '#D2693A', alignItems: 'center', justifyContent: 'center' }}>
          <RNText style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 16 }}>{tr('Try again')}</RNText>
        </Pressable>
      </View>
    );
  }
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        {(scheme) => (
          <AuthProvider>
            <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
            <Guard><Root key={scheme} /></Guard>
            <ThemeFade scheme={scheme} />
            <Splash />
          </AuthProvider>
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
