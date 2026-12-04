import { useState } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { LEVELS, PAY_WITH } from '../constants';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, money, todayLocal } from '../lib/format';
import { ridesCovered, ridesFor, takesRide } from '../lib/packageRides';
import type { SessionPackage } from '../lib/packageRides';
import type { RideType, Slot } from '../lib/types';
import { errorText, qs, useQuery } from '../lib/useApi';
import { Btn, Load, Modal, Table, Tabs } from '../ui/kit';
import { useArenas } from '../ui/pickers';
import { RiderSearch } from './ClassDialog';
import { RiderDialog } from './people/RiderDialog';
import { RiderBookings } from './RiderBookings';

const DAYS = 7;
const UNPAID = 'unpaid';
interface Pack { id: string; name: string; balance: number; status: string; coversRideTypeIds: string[]; singleRide: boolean }
export interface Booked { results: { slotId: string; status: string; message: string | null; holdExpiresAt?: string | null; bookingId?: string; priceMinor?: number; receipt?: string | null }[] }

/** Money taken at the desk while booking: the payment choice, and the method it records. */
const PAID_NOW: Record<string, { method: string; label: string; name: string }> = {
  'paid:cash': { method: 'cash', label: 'Cash', name: 'Cash' },
  'paid:card': { method: 'card_at_desk', label: 'Card', name: 'Card' },
};
const rank = (level: string): number => LEVELS.indexOf(level);

interface Line { slot: Slot; ok: boolean; text: string }

/**
 * One booking window, from the top down: rider, ride, time, payment, then confirm. Only rides and arenas at the rider's level or
 * below are offered. Opened from Slots ("New booking", or a slot's "Book rider") and from a rider's package ("Book sessions"),
 * where it pays from that package and takes no more times than the package covers.
 */
export function BookSlots({ rider: given, pkg, slot, day, onClose, onDone }: { rider?: { id: string; fullName: string }; pkg?: SessionPackage; slot?: Slot; day?: string; onClose: () => void; onDone: () => void }) {
  const { branchId, currency } = useBranch();
  const { can } = useAuth();
  const [rider, setRider] = useState(given ?? null);
  const [openedAt] = useState(() => Date.now());
  const [from, setFrom] = useState(day ?? todayLocal());
  const [chosenDay, setDay] = useState<string | null>(day ?? null);
  const [chosenType, setType] = useState('');
  const [picked, setPicked] = useState<Slot[]>(slot ? [slot] : []);
  const [pay, setPay] = useState<string>('');
  const [terminalRef, setTerminalRef] = useState('');
  const [review, setReview] = useState(false);
  const [tab, setTab] = useState<'new' | 'mine'>('new');
  // A change to a booking is told to the screen behind when this window closes.
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Line[] | null>(null);
  const arenas = useArenas();
  const types = useQuery<{ rideTypes: RideType[] }>(branchId ? `/ride-types${qs({ branchId })}` : null);
  const detail = useQuery<{ level: string; dateOfBirth: string; emergencyContact: unknown }>(rider ? `/riders/${rider.id}` : null);
  const [fixing, setFixing] = useState(false);
  const packs = useQuery<{ packages: Pack[] }>(rider && !pkg ? `/riders/${rider.id}/packages` : null);
  const level = detail.data?.level;
  // The booking rules ask this of a child. Said here, before the desk fills the rest in and is refused at the end.
  const born = detail.data?.dateOfBirth;
  const noContact = !!born && !detail.data!.emergencyContact && new Date(openedAt) < new Date(new Date(born).setFullYear(new Date(born).getFullYear() + 18));
  const within = (l: string) => !!level && rank(l) <= rank(level);

  // A slot opened from the grid already says which rides it takes.
  const rideOptions = ridesFor(types.data?.rideTypes ?? [], pkg).filter((t) => within(t.minLevel) && (!slot || slot.rideTypes.some((x) => x.id === t.id)));
  // One possible ride leaves nothing to choose.
  const rideTypeId = rideOptions.length === 1 ? rideOptions[0]!.id : chosenType;
  const slots = useQuery<{ slots: Slot[] }>(branchId && rideTypeId && !slot ? `/slots${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);

  if (!rider) return <RiderSearch onPick={setRider} onClose={onClose} />;

  const type = rideOptions.find((t) => t.id === rideTypeId);
  const arenaOf = (s: Slot) => arenas.data?.arenas.find((a) => a.id === s.arenaId);
  const suits = (s: Slot) => { const a = arenaOf(s); return s.outdoor || !a || a.supportedLevels.some(within); };
  const offered = (s: Slot) => !s.blocked && s.booked < s.capacity && Date.parse(s.startsAt) > openedAt && s.rideTypes.some((t) => t.id === rideTypeId) && suits(s);
  const chosen = rideTypeId ? picked : [];
  const has = (s: Slot) => picked.some((x) => x.id === s.id);

  // What the rider already bought and can use for this ride is chosen for the desk. Money or "unpaid" is always picked by hand.
  const usable = (packs.data?.packages ?? []).filter((p) => p.status === 'active' && p.balance >= (type?.packageAdjust ?? 1) && takesRide(p, rideTypeId));
  const canSell = can('POST /riders/:/packages');
  const method = canSell ? PAID_NOW[pay]?.method : undefined;
  const unpaid = !pkg && pay === UNPAID;
  const held = method || unpaid ? undefined : usable.find((p) => p.id === pay) ?? usable[0];
  const using = pkg ?? held;
  const most = using ? ridesCovered(using, type) : Number.POSITIVE_INFINITY;
  const ready = !!(pkg || method || unpaid || held) && chosen.length > 0 && chosen.length <= most;
  const toggle = (s: Slot) => setPicked((p) => (p.some((x) => x.id === s.id) ? p.filter((x) => x.id !== s.id) : p.length < most ? [...p, s] : most === 1 ? [s] : p));
  const total = type ? money(type.finalPriceMinor * chosen.length, currency) : '';
  const ordered = [...chosen].sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  async function book() {
    setBusy(true);
    setError(null);
    const paying = method ? { payWith: 'single', method, ...(method === 'card_at_desk' && terminalRef.trim() ? { terminalRef: terminalRef.trim() } : {}) }
      : unpaid ? { payWith: PAY_WITH.OFFICE, payAtSession: true }
        : { payWith: PAY_WITH.PACKAGE, packageId: pkg?.id ?? held!.id };
    try {
      const r = await post<Booked>('/slots/bookings', { slotIds: ordered.map((s) => s.id), riderId: rider!.id, rideTypeId, ...paying });
      setOutcome(r.results.map((x) => ({ slot: ordered.find((s) => s.id === x.slotId)!, ok: x.status !== 'failed',
        text: x.status === 'failed' ? x.message ?? 'Not booked' : x.receipt ? `Booked and paid. Receipt ${x.receipt}` : unpaid ? 'Booked. Unpaid: collect on arrival' : 'Booked' })));
    } catch (e) { setError(errorText(e)); setReview(false); }
    setBusy(false);
  }

  const single = !!(pkg as { singleRide?: boolean } | undefined)?.singleRide;
  const title = `${tr(pkg ? (single ? 'Book ride' : 'Book sessions') : 'New booking')}: ${rider.fullName}`;
  const when = (s: Slot) => `${fmtDay(s.startsAt)}, ${fmtTime(s.startsAt)} · ${s.arenaName}`;
  if (outcome) {
    return (
      <Modal title={title} onClose={onDone} wide>
        <Table rowKey={(l) => l.slot.id} rows={outcome} cols={[
          { head: 'When', cell: (l) => `${fmtDay(l.slot.startsAt)}, ${fmtTime(l.slot.startsAt)}` }, { head: 'Arena', cell: (l) => l.slot.arenaName },
          { head: 'Result', width: '2fr', cell: (l) => <span className={l.ok ? '' : 'error'}>{tr(l.text)}</span> },
        ]} />
        <div className="form-actions"><Btn kind="primary" onClick={onDone}>Done</Btn></div>
      </Modal>
    );
  }

  if (review && type && ready) {
    const paidBy = method ? `${tr(PAID_NOW[pay]!.name)} · ${total}` : unpaid ? `${tr('Unpaid, pay on arrival')} · ${total}` : held?.singleRide || single ? tr('Paid single ride') : `${tr('Package')}: ${using!.name}`;
    return (
      <Modal title="Confirm booking" onClose={() => setReview(false)}>
        <div className="form">
          <dl className="facts">
            <div><dt>{tr('Rider')}</dt><dd>{rider.fullName}</dd></div>
            <div><dt>{tr('Ride')}</dt><dd>{type.name}</dd></div>
            <div><dt>{tr('When')}</dt><dd>{ordered.map((s) => <div key={s.id}>{when(s)}</div>)}</dd></div>
            <div><dt>{tr('Payment')}</dt><dd>{paidBy}</dd></div>
          </dl>
          {method && <p className="note"><b>{tr('Have you received the money?')}</b> {total}</p>}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={() => setReview(false)}>Back</Btn>
            <Btn kind="primary" disabled={busy} onClick={() => void book()}>{busy ? 'Booking…' : method ? 'Yes, paid. Book' : 'Confirm booking'}</Btn>
          </div>
        </div>
      </Modal>
    );
  }

  const days = Array.from({ length: DAYS }, (_, i) => addDays(from, i));
  const open = (slots.data?.slots ?? []).filter(offered);
  const onDay = (d: string) => open.filter((s) => fmtDay(s.startsAt) === fmtDay(dayStartIso(d)));
  // The first day with a free time is shown until the desk picks another.
  const shownDay = chosenDay && days.includes(chosenDay) ? chosenDay : days.find((d) => onDay(d).length) ?? days[0]!;
  const byArena = [...new Set(onDay(shownDay).map((s) => s.arenaName))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const move = (to: string) => { setFrom(to < todayLocal() ? todayLocal() : to); setDay(null); };
  const choice = (value: string, text: string, checked: boolean) => (
    <label key={value} className={`choice${checked ? ' on' : ''}`}><input type="radio" name="bs-pay" checked={checked} onChange={() => setPay(value)} /> {text}</label>
  );

  const close = changed ? onDone : onClose;
  const tabbed = !pkg && !slot && can('GET /bookings/register');
  return (
    <Modal title={title} onClose={close} wide>
      <div className="form">
        <div className="book-rider">
          <span className="avatar">{rider.fullName.slice(0, 1).toUpperCase()}</span>
          <div><b>{rider.fullName}</b><span className="sub">{level ? label(level) : tr('Loading…')}</span></div>
          {!given && <Btn small onClick={() => { setRider(null); setType(''); setPicked(slot ? [slot] : []); setPay(''); setTab('new'); }}>Change rider</Btn>}
        </div>
        {noContact && <div className="note warn-note">{tr('This rider is under 18 and has no emergency contact, so booking will be refused.')} <Btn small onClick={() => setFixing(true)}>Add it now</Btn></div>}
        {fixing && <RiderDialog riderId={rider.id} onClose={() => { setFixing(false); detail.reload(); }} onChanged={detail.reload} />}
        {tabbed && <Tabs tabs={[{ id: 'new', label: 'New booking' }, { id: 'mine', label: 'Bookings' }]} value={tab} onChange={setTab} />}
        {tab === 'mine' ? <RiderBookings riderId={rider.id} onChanged={() => { setChanged(true); packs.reload(); }} /> : <>
        {single && <p className="sub">{tr('Single ride')}. {tr('Choose one slot.')}</p>}
        {pkg && !single && <p className="sub">{pkg.name} · {pkg.balance} {tr('rides left')}{type ? <> · {tr('Chosen')}: <b>{picked.length}</b> {tr('of')} {most}</> : null}</p>}
        {slot && !suits(slot) && <p className="note">{tr('This arena is above the rider’s level. Choose another slot.')}</p>}

        <section className="step">
          <h3><i>1</i>{tr('Choose a ride')}</h3>
          {rideOptions.length ? <div className="ride-cards">{rideOptions.map((t) => (
            <button type="button" key={t.id} aria-label={t.name} aria-pressed={t.id === rideTypeId} className={`ride-card${t.id === rideTypeId ? ' on' : ''}`} onClick={() => { setType(t.id); if (!slot) setPicked([]); setPay(''); }}>
              <b>{t.name}</b><span>{money(t.finalPriceMinor, currency)} · {t.durationMinutes} {tr('min')}</span>
            </button>
          ))}</div> : level && types.data ? <p className="note">{tr('No ride here suits this rider’s level.')}</p> : null}
        </section>

        {slot && <section className="step"><h3><i>2</i>{tr('Time')}</h3><p><b>{when(slot)}</b></p></section>}
        {!slot && type && (
          <section className="step">
            <h3><i>2</i>{tr('Pick a day and time')}</h3>
            <div className="actions slot-days">
              <Btn small disabled={from <= todayLocal()} onClick={() => move(addDays(from, -DAYS))}>‹</Btn>
              <Tabs tabs={days.map((d) => ({ id: d, label: fmtDay(dayStartIso(d)) }))} value={shownDay} onChange={setDay} />
              <Btn small onClick={() => move(addDays(from, DAYS))}>›</Btn>
            </div>
            <Load q={slots}>{() => (byArena.length ? <>{byArena.map((name) => {
              const here = onDay(shownDay).filter((s) => s.arenaName === name);
              const levels = arenaOf(here[0]!)?.supportedLevels.map(label).join(', ');
              return (
                <div key={name} className="arena-times">
                  <p><b>{name}</b> <span className="sub">{[levels, here[0]!.coachName].filter(Boolean).join(' · ')}</span></p>
                  <div className="choices">{here.map((s) => (
                    <Btn key={s.id} small kind={has(s) ? 'primary' : 'plain'} onClick={() => toggle(s)}>{`${fmtTime(s.startsAt)} · ${s.capacity - s.booked} ${tr('free')}`}</Btn>
                  ))}</div>
                </div>
              );
            })}</> : <div className="empty">{tr('No free time for this ride on this day.')}</div>)}</Load>
          </section>
        )}

        {type && (pkg ? null : packs.data && (
          <section className="step">
            <h3><i>3</i>{tr('Payment')}</h3>
            <div className="choices pay" role="radiogroup" aria-label={tr('Payment')}>
              {usable.map((p) => choice(p.id, p.singleRide ? `${tr('Paid single ride')}: ${p.name}` : `${tr('Package')}: ${p.name} (${p.balance} ${tr('left')})`, held?.id === p.id))}
              {canSell && Object.entries(PAID_NOW).map(([value, p]) => choice(value, `${tr(p.label)} · ${money(type.finalPriceMinor, currency)}`, pay === value))}
              {choice(UNPAID, `${tr('Unpaid')} · ${money(type.finalPriceMinor, currency)}`, unpaid)}
            </div>
          </section>
        ))}
        {method === 'card_at_desk' && (
          <div className="field">
            <label htmlFor="bs-ref">{tr('Card terminal reference (optional)')}</label>
            <input id="bs-ref" value={terminalRef} onChange={(e) => setTerminalRef(e.target.value)} />
          </div>
        )}

        <div className="sticky-foot">
          <p className="book-summary">{type && ordered.length ? <><b>{type.name}</b> · {ordered.length === 1 ? when(ordered[0]!) : `${ordered.length} ${tr('times chosen')}`}</> : <span className="sub">{tr(type ? 'Pick a time to continue.' : 'Choose a ride to continue.')}</span>}</p>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="form-actions">
            <Btn onClick={close}>Cancel</Btn>
            <Btn kind="primary" disabled={!ready || !type} onClick={() => { setError(null); setReview(true); }}>Review</Btn>
          </div>
        </div>
        </>}
      </div>
    </Modal>
  );
}
