import { ScrollView, View } from 'react-native';
import { ARABIC_ENABLED } from '../config';
import { isRtl, switchLocale, tr } from '../i18n';
import { useAuth } from '../auth';
import { color, font, radius, space } from '../theme';
import { useTheme } from '../themeContext';
import { Avatar, Badge, Btn, Card, Header, Pill, Row, Sub, Text } from '../ui';

export function Account() {
  const { user, branches, branch, setBranchId, signOut } = useAuth();
  const { pref, setPref } = useTheme();
  return (
    <ScrollView contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: 40 }}>
      <Header title={tr('Account')} />
      <View style={{ backgroundColor: color.card, borderRadius: radius.card, padding: 22, flexDirection: 'row', alignItems: 'center', gap: space.l }}>
        <Avatar name={user?.fullName ?? '?'} size={60} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text style={{ fontFamily: font.display, fontSize: 20, letterSpacing: -0.3 }}>{user?.fullName ?? tr('Signed in')}</Text>
          <Row><Badge tone="good" text={user?.role === 'coach' ? tr('Coach') : tr('Rider / parent')} />{branch?.name ? <Sub>{branch.name}</Sub> : null}</Row>
        </View>
      </View>
      {branches.length > 1 && <Card title={tr('Club')}><Row>{branches.map((b) => <Pill key={b.id} text={b.name} on={b.id === branch?.id} onPress={() => setBranchId(b.id)} />)}</Row></Card>}
      <Card title={tr('Appearance')}><Row><Pill text={tr('Light')} on={pref === 'light'} onPress={() => setPref('light')} /><Pill text={tr('Dark')} on={pref === 'dark'} onPress={() => setPref('dark')} /><Pill text={tr('Phone setting')} on={pref === 'system'} onPress={() => setPref('system')} /></Row></Card>
      {ARABIC_ENABLED && <Btn title={isRtl ? 'English' : 'العربية'} onPress={() => void switchLocale()} />}
      <Btn kind="danger" title={tr('Sign out')} onPress={() => void signOut()} />
    </ScrollView>
  );
}
