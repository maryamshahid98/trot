import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useAuth } from '../auth';
import { fmtDate, money } from '../format';
import { tr } from '../i18n';
import { splitRides } from '../packageRides';
import { Icon, ICON } from '../Icon';
import { color, font, PAGE } from '../theme';
import type { Mine, Pack, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { Btn, Empty, Header, Load, Popup, RiderFilter, Text } from '../ui';
import { PlanBooking } from './PlanBooking';

const Fact = ({ name, value, last }: { name: string; value: string; last?: boolean }) => (
  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: color.line }}>
    <Text style={{ color: color.muted, fontSize: 15 }}>{name}</Text>
    <Text style={{ flex: 1, textAlign: 'right', fontSize: 15 }}>{value}</Text>
  </View>
);

/** The three numbers of a package side by side: not yet booked, booked, and used. */
const Counts = ({ pkg, big }: { pkg: Pack; big?: boolean }) => (
  <View style={{ flexDirection: 'row', gap: 10 }}>
    {([['Unbooked', pkg.balance, true], ['Booked', pkg.booked, false], ['Used', pkg.used, false]] as const).map(([name, n, first]) => (
      <View key={name} style={{ flex: 1, gap: 2, paddingVertical: big ? 14 : 10, paddingHorizontal: 12, borderRadius: 12, backgroundColor: first ? color.pillOn : color.alt }}>
        <Text style={{ fontFamily: font.displayBold, fontSize: big ? 30 : 24, lineHeight: big ? 34 : 28, color: first ? color.pillOnInk : color.ink }}>{n}</Text>
        <Text style={{ fontSize: 12.5, color: first ? color.pillOnSub : color.muted }}>{tr(name)}</Text>
      </View>
    ))}
  </View>
);

/** The full details of one package, in a popup in the middle. */
function Details({ rider, pkg, rideTypes, onPlan, onClose }: { rider: Mine; pkg: Pack; rideTypes: RideType[]; onPlan: () => void; onClose: () => void }) {
  const { branch } = useAuth();
  const covered = rideTypes.length ? splitRides(rideTypes, pkg).covered : [];
  return (
    <Popup onClose={onClose}>
      <View style={{ gap: 2, alignItems: 'center' }}>
        <Text style={{ fontFamily: font.display, fontSize: 19, letterSpacing: -0.4, textAlign: 'center' }}>{pkg.name}</Text>
        <Text style={{ color: color.muted, fontSize: 14 }}>{rider.fullName}</Text>
      </View>
      <Counts pkg={pkg} big />
      <View style={{ backgroundColor: color.card, borderRadius: 20, paddingHorizontal: 18 }}>
        <Fact name={tr('Package')} value={pkg.number} />
        <Fact name={tr('Valid until')} value={pkg.validUntil ? fmtDate(pkg.validUntil) : tr('No expiry')} />
        <Fact name={pkg.dueMinor > 0 ? tr('Balance due') : tr('Paid')} value={money(pkg.dueMinor > 0 ? pkg.dueMinor : pkg.totalMinor, branch?.currency)} last />
      </View>
      {covered.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={{ fontFamily: font.semi, fontSize: 15 }}>{tr('Pays for')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {covered.map((t) => (
              <View key={t.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, backgroundColor: color.alt }}>
                <Text style={{ fontSize: 14 }}>{t.name}</Text>
                {t.packageAdjust > 1 ? <Text style={{ fontSize: 12.5, color: color.accentText, fontFamily: font.semi }}>×{t.packageAdjust}</Text> : null}
              </View>
            ))}
          </View>
        </View>
      )}
      {pkg.balance > 0 && <Btn kind="primary" title={tr('Weekly plan')} onPress={onPlan} />}
    </Popup>
  );
}

/** A rider's packages as slim cards in the colours of My bookings: the name, who it is for, the rides left and the date it is valid to. Everything else is inside, one tap away. */
function RiderPacks({ rider, onOpen }: { rider: Mine; onOpen: (p: Pack) => void }) {
  const q = useQuery<{ packages: Pack[] }>(`/riders/${rider.id}/packages`);
  return <Load q={q}>{(d) => {
    const list = d.packages.filter((p) => p.status === 'active');
    if (!list.length) return <Empty icon={ICON.tag}>{`${tr('No active package for')} ${rider.fullName}.`}</Empty>;
    return (
      <View style={{ gap: 12 }}>
        {list.map((k) => {
          const low = k.balance <= 1;
          return (
            <Pressable key={k.id} accessibilityRole="button" accessibilityLabel={`${k.name}, ${k.balance} ${tr('rides left')}`} onPress={() => onOpen(k)} style={({ pressed }) => ({ backgroundColor: color.card, borderRadius: 26, paddingVertical: 18, paddingHorizontal: 20, gap: 16, opacity: pressed ? 0.7 : 1 })}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: font.display, fontSize: 19, letterSpacing: -0.3 }} numberOfLines={1}>{k.name}</Text>
                  <Text style={{ color: color.muted, fontSize: 13.5 }} numberOfLines={1}>{rider.fullName}</Text>
                </View>
                <Icon d={ICON.right} size={18} tint={color.muted} />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                  <Text style={{ fontFamily: font.displayBold, fontSize: 30, lineHeight: 34, color: low ? color.danger : color.ink }}>{k.balance}</Text>
                  <Text style={{ color: color.muted, fontSize: 14 }}>{tr('rides left')}</Text>
                </View>
                <Text style={{ color: color.accentText, fontSize: 13, fontFamily: font.semi }} numberOfLines={1}>{k.validUntil ? `${tr('Valid until')} ${fmtDate(k.validUntil)}` : tr('No expiry')}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    );
  }}</Load>;
}

export function Packages() {
  const { branch } = useAuth();
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine');
  const types = useQuery<{ rideTypes: RideType[] }>(branch ? `/ride-types${qs({ branchId: branch.id })}` : null);
  const [plan, setPlan] = useState<{ rider: Mine; pkg: Pack } | null>(null);
  const [open, setOpen] = useState<{ rider: Mine; pkg: Pack } | null>(null);
  const [version, setVersion] = useState(0);
  const [who, setWho] = useState('all');
  return (
    <ScrollView contentContainerStyle={PAGE} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={riders.loading} onRefresh={riders.reload} />}>
      <Header title={tr('My packages')} />
      <RiderFilter riders={riders.data?.riders ?? []} value={who} onChange={setWho} />
      <Load q={riders}>{(d) => d.riders.length ? <>{d.riders.filter((r) => who === 'all' || r.id === who).map((r) => <RiderPacks key={`${r.id}-${version}`} rider={r} onOpen={(pkg) => setOpen({ rider: r, pkg })} />)}</> : <Empty>{tr('No riders on your account yet.')}</Empty>}</Load>
      {open && !plan && <Details rider={open.rider} pkg={open.pkg} rideTypes={types.data?.rideTypes ?? []} onClose={() => setOpen(null)} onPlan={() => { setPlan(open); setOpen(null); }} />}
      {plan && <PlanBooking rider={plan.rider} pkg={plan.pkg} onClose={() => setPlan(null)} onDone={() => { setPlan(null); setVersion((v) => v + 1); }} />}
    </ScrollView>
  );
}
