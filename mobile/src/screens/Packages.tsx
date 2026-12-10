import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useAuth } from '../auth';
import { fmtDate, money } from '../format';
import { tr } from '../i18n';
import { includedRide } from '../packageRides';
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
const Counts = ({ pkg }: { pkg: Pack }) => (
  <View style={{ flexDirection: 'row', gap: 10 }}>
    {([['Unbooked', pkg.balance], ['Booked', pkg.booked], ['Used', pkg.used]] as const).map(([name, n]) => (
      <View key={name} style={{ flex: 1, alignItems: 'center', gap: 2, paddingVertical: 12, borderRadius: 16, backgroundColor: color.alt }}>
        <Text style={{ fontFamily: font.displayBold, fontSize: 28, lineHeight: 32, color: name === 'Unbooked' && n <= 1 ? color.danger : color.ink }}>{n}</Text>
        <Text style={{ fontSize: 13, color: color.muted }}>{tr(name)}</Text>
      </View>
    ))}
  </View>
);

/** The full details of one package, in a popup in the middle. */
function Details({ rider, pkg, rideTypes, onPlan, onClose }: { rider: Mine; pkg: Pack; rideTypes: RideType[]; onPlan: () => void; onClose: () => void }) {
  const { branch } = useAuth();
  const included = includedRide(rideTypes, pkg);
  return (
    <Popup onClose={onClose}>
      <View style={{ gap: 2, alignItems: 'center' }}>
        <Text style={{ fontFamily: font.display, fontSize: 19, letterSpacing: -0.4, textAlign: 'center' }}>{pkg.name}</Text>
        <Text style={{ color: color.muted, fontSize: 14 }}>{rider.fullName}</Text>
      </View>
      <View style={{ backgroundColor: color.card, borderRadius: 20, paddingHorizontal: 18 }}>
        <Fact name={tr('Package')} value={pkg.number} />
        <Fact name={tr('Valid until')} value={pkg.validUntil ? fmtDate(pkg.validUntil) : tr('No expiry')} />
        <Fact name={pkg.dueMinor > 0 ? tr('Balance due') : tr('Paid')} value={money(pkg.dueMinor > 0 ? pkg.dueMinor : pkg.totalMinor, branch?.currency)} last />
      </View>
      {rideTypes.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={{ fontFamily: font.semi, fontSize: 15 }}>{tr('Pays for')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 999, backgroundColor: color.alt }}>
              <Text style={{ fontSize: 14 }}>{included ? included.name : tr('All rides')}</Text>
              {included && included.packageAdjust > 1 ? <Text style={{ fontSize: 12.5, color: color.accentText, fontFamily: font.semi }}>×{included.packageAdjust}</Text> : null}
            </View>
          </View>
        </View>
      )}
      {pkg.balance > 0 && <Btn kind="primary" title={tr('Weekly plan')} onPress={onPlan} />}
    </Popup>
  );
}

/** A rider's packages as cards in the colours of My bookings: the name, who it is for, its rides (unbooked, booked, used) and the date it is valid to. Everything else is inside, one tap away. */
function RiderPacks({ rider, onOpen }: { rider: Mine; onOpen: (p: Pack) => void }) {
  const q = useQuery<{ packages: Pack[] }>(`/riders/${rider.id}/packages`);
  return <Load q={q}>{(d) => {
    const list = d.packages.filter((p) => p.status === 'active');
    if (!list.length) return <Empty icon={ICON.tag}>{`${tr('No active package for')} ${rider.fullName}.`}</Empty>;
    return (
      <View style={{ gap: 12 }}>
        {list.map((k) => (
          <Pressable key={k.id} accessibilityRole="button" accessibilityLabel={`${k.name}, ${k.balance} ${tr('Unbooked')}, ${k.booked} ${tr('Booked')}, ${k.used} ${tr('Used')}`} onPress={() => onOpen(k)} style={({ pressed }) => ({ backgroundColor: color.card, borderRadius: 26, paddingVertical: 18, paddingHorizontal: 20, gap: 14, opacity: pressed ? 0.7 : 1 })}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontFamily: font.display, fontSize: 19, letterSpacing: -0.3 }} numberOfLines={1}>{k.name}</Text>
                <Text style={{ color: color.muted, fontSize: 13.5 }} numberOfLines={1}>{rider.fullName}</Text>
              </View>
              <Icon d={ICON.right} size={18} tint={color.muted} />
            </View>
            <Counts pkg={k} />
            <Text style={{ color: color.accentText, fontSize: 13, fontFamily: font.semi }} numberOfLines={1}>{k.validUntil ? `${tr('Valid until')} ${fmtDate(k.validUntil)}` : tr('No expiry')}</Text>
          </Pressable>
        ))}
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
