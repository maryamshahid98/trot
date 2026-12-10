import type { ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useAuth } from '../auth';
import { ARABIC_ENABLED } from '../config';
import { Icon, ICON } from '../Icon';
import { isRtl, switchLocale, tr } from '../i18n';
import { color, font, PAGE } from '../theme';
import { useTheme } from '../themeContext';
import { useState } from 'react';
import type { Mine } from '../types';
import { useQuery } from '../useQuery';
import { Header, initials, Text } from '../ui';
import { AddChild, RiderInfo, RidersList } from './Riders';
import { ChangePassword } from './ChangePassword';

const Group = ({ title, children }: { title?: string; children: ReactNode }) => (
  <View style={{ gap: 8 }}>
    {title ? <Text style={{ marginLeft: 16, fontSize: 12.5, color: color.onBgSub, textTransform: 'uppercase', letterSpacing: 0.6 }}>{title}</Text> : null}
    <View style={{ backgroundColor: color.card, borderRadius: 18, overflow: 'hidden' }}>{children}</View>
  </View>
);

/** A row of a grouped list, as on an iPhone: a small icon, a title, and a tick or arrow on the right. */
function Line({ icon, text, on, onPress, last }: { icon: string; text: string; on?: boolean; onPress: () => void; last?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, backgroundColor: pressed ? color.alt : 'transparent' })}>
      <Icon d={icon} size={21} tint={color.accent} />
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 54, gap: 8, borderBottomWidth: last ? 0 : 1, borderBottomColor: color.line }}>
        <Text style={{ flex: 1, fontSize: 16 }}>{text}</Text>
        {on ? <Icon d={ICON.tick} size={20} tint={color.accent} /> : null}
      </View>
    </Pressable>
  );
}

/** Your account: who you are, the club, the look of the app, and sign out. */
export function Account() {
  const { user, role, branches, branch, setBranchId, signOut } = useAuth();
  const { pref, setPref } = useTheme();
  const riders = useQuery<{ riders: Mine[] }>(role === 'coach' ? null : '/riders/mine');
  // The club decides whether families may add a rider themselves; the server says so, and the button follows it.
  const perms = useQuery<{ can: string[] }>(role === 'coach' ? null : '/auth/permissions');
  const mayAdd = !!perms.data?.can.includes('POST /riders');
  const [info, setInfo] = useState<Mine | null>(null);
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState(false);
  return (
    <ScrollView contentContainerStyle={PAGE} showsVerticalScrollIndicator={false}>
      <Header title={tr('Account')} back={role !== 'coach'} />
      <View style={{ backgroundColor: color.card, borderRadius: 22, padding: 18, flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: color.accentInk, fontFamily: font.displayBold, fontSize: 24, letterSpacing: 1 }}>{initials(user?.fullName ?? '?')}</Text>
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontFamily: font.display, fontSize: 20, letterSpacing: -0.3 }} numberOfLines={1}>{user?.fullName ?? tr('Signed in')}</Text>
          <Text style={{ color: color.muted, fontSize: 14 }}>{role === 'coach' ? tr('Coach') : tr('Rider / parent')}{branch?.name ? ` · ${branch.name}` : ''}</Text>
        </View>
      </View>

      {role !== 'coach' && (
        <Group title={tr('Riders')}>
          <RidersList q={riders} onOpen={setInfo} />
          {mayAdd
            ? <Line icon={ICON.plus} text={tr('Add a child')} onPress={() => setAdding(true)} last />
            : perms.data ? <Text style={{ padding: 16, paddingTop: 12, color: color.muted, fontSize: 13.5, lineHeight: 19, borderTopWidth: 1, borderTopColor: color.line }}>{tr('To add a child or change a rider, please ask the club.')}</Text> : null}
        </Group>
      )}

      {branches.length > 1 && (
        <Group title={tr('Club')}>{branches.map((b, i) => <Line key={b.id} icon={ICON.club} text={b.name} on={b.id === branch?.id} onPress={() => setBranchId(b.id)} last={i === branches.length - 1} />)}</Group>
      )}

      <Group title={tr('Appearance')}>
        <View style={{ flexDirection: 'row', padding: 4, gap: 4, margin: 8, backgroundColor: color.alt, borderRadius: 999 }}>
          {([['light', 'Light', ICON.sun], ['dark', 'Dark', ICON.moon], ['system', 'Auto', ICON.auto]] as const).map(([k, name, icon]) => (
            <Pressable key={k} accessibilityRole="button" accessibilityLabel={tr(name)} accessibilityState={{ selected: pref === k }} onPress={() => setPref(k)} style={{ flex: 1, height: 38, borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: pref === k ? color.card : 'transparent' }}>
              <Icon d={icon} size={21} tint={pref === k ? color.accent : color.muted} />
            </Pressable>
          ))}
        </View>
      </Group>

      {ARABIC_ENABLED && <Group title={tr('Language')}><Line icon={ICON.globe} text={isRtl ? 'English' : 'العربية'} onPress={() => void switchLocale()} last /></Group>}

      <Group title={tr('Security')}><Line icon={ICON.lock} text={tr('Change password')} onPress={() => setPassword(true)} last /></Group>

      <Pressable accessibilityRole="button" onPress={() => void signOut()} style={{ height: 54, borderRadius: 999, backgroundColor: color.card, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ color: color.danger, fontFamily: font.semi, fontSize: 16.5 }}>{tr('Sign out')}</Text>
      </Pressable>
      {info && <RiderInfo rider={info} onClose={() => setInfo(null)} />}
      {adding && <AddChild onClose={() => setAdding(false)} onDone={() => { setAdding(false); riders.reload(); }} />}
      {password && <ChangePassword onClose={() => setPassword(false)} />}
    </ScrollView>
  );
}
