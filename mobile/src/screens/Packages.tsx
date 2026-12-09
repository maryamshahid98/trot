import { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useAuth } from '../auth';
import { fmtDate, money } from '../format';
import { tr } from '../i18n';
import { splitRides } from '../packageRides';
import { ICON } from '../Icon';
import { color, font, radius, space } from '../theme';
import type { Mine, Pack, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { Btn, Empty, Header, Load, Row, Segments, Sub, Text } from '../ui';
import { PlanBooking } from './PlanBooking';

/** What a package has done, as on the website: rides not booked yet, booked and still to come, already used. */
function Counts({ left, booked, used }: { left: number; booked: number; used: number }) {
  return (
    <View style={{ flexDirection: 'row', gap: space.s }}>
      {([['Unbooked', left], ['Booked', booked], ['Used', used]] as const).map(([name, n]) => (
        <View key={name} style={{ flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 16, backgroundColor: color.field }}>
          <Text style={{ fontFamily: font.displayBold, fontSize: 30, lineHeight: 34 }}>{n}</Text>
          <Sub>{tr(name)}</Sub>
        </View>
      ))}
    </View>
  );
}

function RiderPacks({ rider, rideTypes, onPlan }: { rider: Mine; rideTypes: RideType[]; onPlan: (p: Pack) => void }) {
  const { branch } = useAuth();
  const q = useQuery<{ packages: Pack[] }>(`/riders/${rider.id}/packages`);
  return <Load q={q}>{(d) => {
    const list = d.packages.filter((p) => p.status === 'active');
    if (!list.length) return <Empty icon={ICON.tag}>{`${tr('No active package for')} ${rider.fullName}.`}</Empty>;
    return <>{list.map((k) => (
      <View key={k.id} style={{ borderRadius: radius.card, backgroundColor: color.card, padding: 22, gap: space.l }}>
        <View style={{ gap: 2 }}>
          <Text style={{ fontFamily: font.display, fontSize: 17, letterSpacing: -0.3 }}>{k.name}</Text>
          <Sub>{rider.fullName}</Sub>
          <Sub>{tr('Rider PackageID')}: {k.number} · {k.validUntil ? `${tr('Valid until')} ${fmtDate(k.validUntil)}` : tr('No expiry')}</Sub>
        </View>
        <Segments parts={[{ n: k.used, tint: color.ink }, { n: k.booked, tint: color.accent }, { n: k.balance, tint: color.line }]} />
        <Counts left={k.balance} booked={k.booked} used={k.used} />
        {rideTypes.length > 0 && (
          <Row>
            <Sub>{tr('Pays for')}</Sub>
            {splitRides(rideTypes, k).covered.map((t) => (
              <View key={t.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 12, borderRadius: radius.pill, backgroundColor: color.field }}>
                <Text style={{ fontSize: 13 }}>{t.name}</Text>
                {t.packageAdjust > 1 && <Text style={{ fontSize: 12, fontFamily: font.semi, paddingHorizontal: 7, borderRadius: radius.pill, backgroundColor: color.accent, color: color.accentInk, overflow: 'hidden' }}>{t.packageAdjust} {tr('rides')}</Text>}
              </View>
            ))}
          </Row>
        )}
        <Sub>{tr('Total')} {money(k.totalMinor, branch?.currency)} · {k.dueMinor > 0 ? <Text style={{ color: color.danger, fontFamily: font.semi }}>{`${tr('Balance due')} ${money(k.dueMinor, branch?.currency)}`}</Text> : tr('Paid')}</Sub>
        {k.balance > 0 && <Row><Btn small kind="primary" title={tr('Weekly plan')} onPress={() => onPlan(k)} /></Row>}
      </View>
    ))}</>;
  }}</Load>;
}

export function Packages() {
  const { branch } = useAuth();
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine');
  const types = useQuery<{ rideTypes: RideType[] }>(branch ? `/ride-types${qs({ branchId: branch.id })}` : null);
  const [plan, setPlan] = useState<{ rider: Mine; pkg: Pack } | null>(null);
  const [version, setVersion] = useState(0);
  return (
    <ScrollView contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: 40 }} refreshControl={<RefreshControl refreshing={riders.loading} onRefresh={riders.reload} />}>
      <Header title={tr('My packages')} />
      <Load q={riders}>{(d) => d.riders.length ? <>{d.riders.map((r) => <RiderPacks key={`${r.id}-${version}`} rider={r} rideTypes={types.data?.rideTypes ?? []} onPlan={(pkg) => setPlan({ rider: r, pkg })} />)}</> : <Empty>{tr('No riders on your account yet.')}</Empty>}</Load>
      {plan && <PlanBooking rider={plan.rider} pkg={plan.pkg} onClose={() => setPlan(null)} onDone={() => { setPlan(null); setVersion((v) => v + 1); }} />}
    </ScrollView>
  );
}
