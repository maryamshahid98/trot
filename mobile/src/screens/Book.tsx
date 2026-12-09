import { useEffect, useState } from 'react';
import { useNavigation, useRoute } from '@react-navigation/native';
import { tr } from '../i18n';
import { ScrollView, View } from 'react-native';
import { errorText, post } from '../api';
import { useAuth } from '../auth';
import { fmtDate, fmtDateTime, money } from '../format';
import { DateSlots } from '../DateSlots';
import { ridesFor } from '../packageRides';
import { PAGE, color, space } from '../theme';
import type { Free, Mine, Pack, RideType } from '../types';
import { qs, useQuery } from '../useQuery';
import { waiting } from './Riders';
import { Notice, ResultRow, Success, Btn, Empty, ErrorText, Header, Load, Option, Pill, Row, Step, Sub } from '../ui';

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
  // The home screen can open this with a ride already chosen; it is used once, so choosing the same ride again later works too.
  const wanted = (useRoute().params as { typeId?: string } | undefined)?.typeId;
  const nav = useNavigation();
  useEffect(() => {
    if (!wanted) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTypeId(wanted); setChosen([]);
    nav.setParams({ typeId: undefined } as never);
  }, [wanted, nav]);
  // 'office' for paying at the club, a package's id to use that package, or nothing yet (the package that runs out first is used).
  const [payChoice, setPayChoice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ slot: Free; text: string; ok: boolean }[] | null>(null);
  const who = rider ?? riders.data?.riders[0] ?? null;
  const packs = useQuery<{ packages: Pack[] }>(who ? `/riders/${who.id}/packages` : null);
  const type = types.data?.rideTypes.find((t) => t.id === typeId) ?? null;
  const firstAt = chosen.map((c) => c.startsAt).sort()[0];
  // Every package that can pay for this ride: active, with rides left, covering this type, and not out of date by the first chosen time.
  const usable = (packs.data?.packages ?? [])
    .filter((p) => p.status === 'active' && p.balance > 0 && (!type || ridesFor(types.data?.rideTypes ?? [], p).some((t) => t.id === type.id)) && (!p.validUntil || !firstAt || p.validUntil >= firstAt))
    .sort((a, b) => (a.validUntil ?? '9').localeCompare(b.validUntil ?? '9') || a.number.localeCompare(b.number));
  const pack = payChoice === 'office' ? null : usable.find((p) => p.id === payChoice) ?? usable[0] ?? null;
  const usePack = !!pack;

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


  return (
    <ScrollView contentContainerStyle={PAGE} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      <Header kicker={branch?.name} title={tr('Book a ride')} />
      <Load q={riders}>{(d) => !d.riders.length ? <Empty>{tr('No riders on your account yet. Add a child in Account, or ask the club.')}</Empty> : (
        <View style={{ gap: space.l }}>
          {d.riders.length > 1 && <Step n={1} title={tr('Who is riding?')}><Row>{d.riders.map((r) => <Choice key={r.id} text={r.fullName} on={who?.id === r.id} onPress={() => { setRider(r); setChosen([]); setPayChoice(null); }} />)}</Row></Step>}
          {who && waiting(who) && <Notice tone="warn" title={`${who.fullName}: ${tr('waiting for the club to approve')}`}>{tr('Booking opens as soon as the club has checked the details. You do not need to do anything.')}</Notice>}
          {(!who || !waiting(who)) && <Load q={types}>{(t) => (
            <Step n={d.riders.length > 1 ? 2 : 1} title={tr('Ride type')}>
              <View style={{ gap: 10 }}>{t.rideTypes.filter((x) => x.active).map((x) => <Option key={x.id} title={x.name} sub={`${x.durationMinutes} min`} right={money(x.finalPriceMinor, branch?.currency)} on={typeId === x.id} onPress={() => { setTypeId(x.id); setChosen([]); }} />)}</View>
              {type && <Sub style={{ color: color.onBgSub }}>{type.durationMinutes} min · {money(type.finalPriceMinor, branch?.currency)}</Sub>}
            </Step>
          )}</Load>}
          {type && who && !waiting(who) && branch && <>
            <Step n={d.riders.length > 1 ? 3 : 2} title={tr('Date and time')}><DateSlots ask={{ branchId: branch.id, rideTypeId: type.id, riderId: who.id }} picked={chosen} onToggle={(s) => setChosen((c) => c.some((x) => x.id === s.id) ? c.filter((x) => x.id !== s.id) : [...c, s])} /></Step>
            {usable.length > 0 && <Step n={d.riders.length > 1 ? 4 : 3} title={tr('Payment')}><View style={{ gap: 10 }}>{usable.map((p) => <Option key={p.id} title={p.name} sub={`${p.balance} ${tr('rides left')} · ${p.validUntil ? `${tr('Valid until')} ${fmtDate(p.validUntil)}` : tr('No expiry')}`} on={pack?.id === p.id} onPress={() => setPayChoice(p.id)} />)}<Option title={tr('Pay at the club')} sub={tr('Pay when you arrive')} on={!pack} onPress={() => setPayChoice('office')} /></View></Step>}
            <ErrorText>{error}</ErrorText>
            <Btn kind="primary" disabled={!chosen.length || busy} title={chosen.length ? `${tr('Book')} ${chosen.length} ${chosen.length === 1 ? tr('ride') : tr('rides')}` : 'Choose a time'} onPress={() => void book()} />
          </>}
        </View>
      )}</Load>
      {done && (() => {
        const good = done.filter((d) => d.ok).length;
        const close = () => { setDone(null); setTypeId(null); };
        return (
          <Success ok={good > 0} title={good === 0 ? tr('Not booked') : good === done.length ? tr('Booking done') : tr('Partly booked')} sub={good === done.length ? tr('See you at the club.') : `${good} / ${done.length}`} onDone={close}>
            {done.map((d) => <ResultRow key={d.slot.id} ok={d.ok} title={fmtDateTime(d.slot.startsAt)} note={d.text} />)}
          </Success>
        );
      })()}
    </ScrollView>
  );
}
