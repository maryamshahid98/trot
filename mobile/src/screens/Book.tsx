import { useState } from 'react';
import { tr } from '../i18n';
import { ScrollView, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { fmtDateTime, money } from '../format';
import { DateSlots } from '../DateSlots';
import { color, space } from '../theme';
import type { Free, Mine, Pack, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { Btn, Card, Empty, ErrorText, Header, Load, Pill, Row, Step, Sub, Text } from '../ui';

interface Result { slotId: string; status: string; message?: string; payWith?: string }

const Choice = Pill;

/** Book one or several free times, paying from a package when the rider has one, otherwise at the club. */
export function Book() {
  const { branch } = useAuth();
  const riders = useQuery<{ riders: Mine[] }>('/riders/mine');
  const types = useQuery<{ rideTypes: RideType[] }>(branch ? `/ride-types${qs({ branchId: branch.id })}` : null);
  const [rider, setRider] = useState<Mine | null>(null);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Free[]>([]);
  const [atOffice, setAtOffice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ slot: Free; text: string; ok: boolean }[] | null>(null);
  const who = rider ?? riders.data?.riders[0] ?? null;
  const packs = useQuery<{ packages: Pack[] }>(who ? `/riders/${who.id}/packages` : null);
  const type = types.data?.rideTypes.find((t) => t.id === typeId) ?? null;
  const pack = (packs.data?.packages ?? []).filter((p) => p.status === 'active' && p.balance > 0).sort((a, b) => (a.validUntil ?? '9').localeCompare(b.validUntil ?? '9'))[0] ?? null;
  const usePack = !!pack && !atOffice;

  const book = async () => {
    setBusy(true); setError(null);
    const list = [...chosen].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    try {
      const r = await post<{ results: Result[] }>('/slots/bookings', { slotIds: list.map((s) => s.id), riderId: who!.id, rideTypeId: typeId, ...(usePack ? { payWith: 'package', packageId: pack!.id, elsePayAtOffice: true } : { payWith: 'office' }) });
      setDone(r.results.map((x) => ({ slot: list.find((s) => s.id === x.slotId)!, ok: x.status !== 'failed', text: x.status === 'failed' ? x.message ?? tr('Not booked') : x.status === 'pending_office_payment' ? tr('Booked. Pay at the club when you come.') : x.payWith === 'package' ? tr('Booked from your package.') : tr('Booked.') })));
      setChosen([]);
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };

  if (done) return (
    <ScrollView contentContainerStyle={{ padding: space.l, gap: space.m }}>
      <Header title={tr('Your booking')} />
      {done.map((d) => <Card key={d.slot.id} title={fmtDateTime(d.slot.startsAt)}><Text style={{ color: d.ok ? color.goodFg : color.danger }}>{d.text}</Text></Card>)}
      <Btn kind="primary" title={tr('Done')} onPress={() => { setDone(null); setTypeId(null); }} />
    </ScrollView>
  );

  return (
    <ScrollView contentContainerStyle={{ padding: space.l, gap: space.l }} keyboardShouldPersistTaps="handled">
      <Header kicker={branch?.name} title={tr('Book a ride')} />
      <Load q={riders}>{(d) => !d.riders.length ? <Empty>{tr('No riders on your account yet. Please ask the club to add one.')}</Empty> : (
        <View style={{ gap: space.l }}>
          {d.riders.length > 1 && <Step n={1} title={tr('Who is riding?')}><Row>{d.riders.map((r) => <Choice key={r.id} text={r.fullName} on={who?.id === r.id} onPress={() => { setRider(r); setChosen([]); }} />)}</Row></Step>}
          <Load q={types}>{(t) => (
            <Step n={d.riders.length > 1 ? 2 : 1} title={tr('Ride type')}>
              <Row>{t.rideTypes.filter((x) => x.active).map((x) => <Choice key={x.id} text={x.name} on={typeId === x.id} onPress={() => { setTypeId(x.id); setChosen([]); }} />)}</Row>
              {type && <Sub>{type.durationMinutes} min · {money(type.finalPriceMinor, branch?.currency)}</Sub>}
            </Step>
          )}</Load>
          {type && who && branch && <>
            <Step n={d.riders.length > 1 ? 3 : 2} title={tr('Date and time')}><DateSlots ask={{ branchId: branch.id, rideTypeId: type.id, riderId: who.id }} picked={chosen} onToggle={(s) => setChosen((c) => c.some((x) => x.id === s.id) ? c.filter((x) => x.id !== s.id) : [...c, s])} /></Step>
            {pack && <Step n={d.riders.length > 1 ? 4 : 3} title={tr('Payment')}><Row><Choice text={`${tr('Use package')} ${pack.name} (${pack.balance} ${tr('left')})`} on={usePack} onPress={() => setAtOffice(false)} /><Choice text={tr('Pay at the club')} on={!usePack} onPress={() => setAtOffice(true)} /></Row></Step>}
            <ErrorText>{error}</ErrorText>
            <Btn kind="primary" disabled={!chosen.length || busy} title={chosen.length ? `${tr('Book')} ${chosen.length} ${chosen.length === 1 ? tr('ride') : tr('rides')}` : 'Choose a time'} onPress={() => void book()} />
          </>}
        </View>
      )}</Load>
    </ScrollView>
  );
}
