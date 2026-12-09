import { ActivityIndicator, View } from 'react-native';
import { useFonts } from 'expo-font';
import { Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_800ExtraBold } from '@expo-google-fonts/fraunces';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold } from '@expo-google-fonts/inter';
import { NavigationContainer } from '@react-navigation/native';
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
import { Icon, ICON } from './src/Icon';
import { ThemeProvider } from './src/themeContext';
import { tr } from './src/i18n';

const Tab = createBottomTabNavigator();
const ICONS: Record<string, string> = { Bookings: ICON.calendar, Book: ICON.plus, Packages: ICON.tag, Account: ICON.user, Rides: ICON.check };
/** Tab options: room for the status bar at the top, and a small icon that needs no icon font. */
const useOptions = () => {
  const { top, bottom } = useSafeAreaInsets();
  return (name: string) => ({
    headerShown: false, tabBarActiveTintColor: color.ink, tabBarInactiveTintColor: color.muted, sceneStyle: { backgroundColor: color.bg, paddingTop: top },
    tabBarStyle: { backgroundColor: color.bg, borderTopColor: color.line, height: 64 + bottom, paddingTop: 6, paddingBottom: bottom }, tabBarLabelStyle: { fontFamily: font.semi, fontSize: 11 },
    tabBarLabel: tr(name), tabBarIcon: ({ focused, color: c }: { focused: boolean; color: string }) => (
      <View style={{ width: 56, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: focused ? color.warnBg : 'transparent' }}>
        <Icon d={ICONS[name]!} size={21} tint={focused ? color.warnFg : c} />
      </View>
    ),
  });
};

function Customer() {
  const o = useOptions();
  return (
    <Tab.Navigator>
      <Tab.Screen name="Bookings" component={MyBookings} options={o('Bookings')} />
      <Tab.Screen name="Book" component={Book} options={o('Book')} />
      <Tab.Screen name="Packages" component={Packages} options={o('Packages')} />
      <Tab.Screen name="Account" component={Account} options={o('Account')} />
    </Tab.Navigator>
  );
}
function Coach() {
  const o = useOptions();
  return (
    <Tab.Navigator>
      <Tab.Screen name="Rides" component={Rides} options={o('Rides')} />
      <Tab.Screen name="Account" component={Account} options={o('Account')} />
    </Tab.Navigator>
  );
}

function Root() {
  const { ready, role } = useAuth();
  const [fontsReady] = useFonts({ Fraunces_600SemiBold, Fraunces_700Bold, Fraunces_800ExtraBold, Inter_400Regular, Inter_500Medium, Inter_600SemiBold });
  if (!ready || !fontsReady) return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: color.bg }}><ActivityIndicator color={color.accent} /></View>;
  if (!role) return <Login />;
  return <NavigationContainer>{role === 'coach' ? <Coach /> : <Customer />}</NavigationContainer>;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        {(scheme) => (
          <AuthProvider>
            <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
            <Root key={scheme} />
          </AuthProvider>
        )}
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
