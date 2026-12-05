import { paysFor } from '../lib/packageRides';
import { tr } from '../i18n';
import { useLevelLine } from '../lib/levelLimits';
import type { FieldDef, Slot } from '../ui/FormDialog';
import { useState } from 'react';
import { api, ApiError, post } from '../api/client';
import type { Problem } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ADJUSTMENT_KINDS, LEVELS, MANAGER_ROLES, SHOW } from '../constants';
import type { Role } from '../constants';
import { useBranch } from '../lib/branch';
import { fmtDateTime, label, money, toMinor, fromMinor } from '../lib/format';
import { errorText, qs, useQuery } from '../lib/useApi';
import type { PackageType, Receipt, RideType } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Btn, Card, Load, Pager, Modal, PageHead, Table, Tabs, useAct, useToast, More } from '../ui/kit';
import { PaidReceipt } from './ClassDialog';
import { MoneyDue } from './MoneyDue';
import { ReceiptSheet } from './ReceiptSheet';
import { opts, useArenas, useStaff } from '../ui/pickers';
import { asValues, numberOrNull, textOrNull, given } from '../lib/form';
import type { Values } from '../ui/FormDialog';
import { InvoicesTab } from './Invoices';

interface Adj { id: string; kind: string; amountMinor: number; reason: string; approvedBy: string | null; createdAt?: string }
type F = null | 'newPkg' | 'newRide' | { editPkg: PackageType } | { editRide: RideType } | { receipt: Receipt } | { paid: string };

/** What the server must let a person read for each tab to be worth showing. */
const TAB_NEEDS: Record<string, string> = { receipts: 'GET /receipts', invoices: 'GET /invoices', packages: 'GET /package-types', rides: 'GET /ride-types', unpaid: 'GET /bookings/money-due', refunds: 'GET /bookings/money-due' };

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function Money({ scope = 'finance' }: { scope?: 'finance' | 'offers' }) {
  const { user, can } = useAuth();
  const { branchId, branch, currency } = useBranch();
  const manager = MANAGER_ROLES.includes(user!.role as Role);
  const approves = can('POST /adjustments/:/approve');
  const [tab, setTab] = useState<'receipts' | 'invoices' | 'packages' | 'rides' | 'unpaid' | 'refunds'>(scope === 'offers' ? 'rides' : 'receipts');
  const [offset, setOffset] = useState(0);
  const [f, setF] = useState<F>(null);
  const receipts = useQuery<{ total: number; receipts: Receipt[] }>(branchId && tab === 'receipts' ? `/receipts${qs({ branchId, limit: 25, offset })}` : null);
  const pkgs = useQuery<{ packageTypes: PackageType[] }>(branchId && tab === 'packages' ? `/package-types${qs({ branchId, includeInactive: 'true' })}` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId && (tab === 'rides' || tab === 'packages') ? `/ride-types${qs({ branchId, includeInactive: 'true' })}` : null);
  const reload = () => { receipts.reload(); pkgs.reload(); rides.reload(); setF(null); };

  const arenas = useArenas();
  const coaches = useStaff('coach');
  const toast = useToast();
  const levelLine = useLevelLine(branchId);
  const [level, setLevel] = useState<string>(LEVELS[0]);
  const watch = (v: Values) => setLevel(String(v.minLevel));
  const pkgLimits = (v: Values) => ({ levels: v.levels ?? [], defaultRideTypeId: textOrNull(v.defaultRideTypeId), validDays: numberOrNull(v.validDays), discountMinor: toMinor(String(v.discount || 0)) });
  const rideName = (id: string | null) => rides.data?.rideTypes.find((t) => t.id === id)?.name ?? '—';
  /** A ride that runs in any arena takes the arena's level, so it has no route or level of its own. */
  const rideBody = (v: Values) => {
    // Outdoors there is no arena to take a level from, so the ride has its own (the lowest, when levels are not asked).
    const indoor = v.place === 'indoor';
    const any = indoor && (!SHOW.rideLevels || v.anyArena === true);
    return {
      name: v.name, anyArena: any, trial: v.trial === true, arenaId: null, minLevel: any || !SHOW.rideLevels ? LEVELS[0] : v.minLevel,
      durationMinutes: Number(v.durationMinutes), priceMinor: toMinor(String(v.price || 0)), discountPercent: Number(v.discountPercent || 0),
      packageAdjust: Number(v.packageAdjust || 1), ownPackageOnly: v.ownPackageOnly === true,
      inArena: indoor, arenaIds: indoor ? (v.arenaIds ?? []) : [],
      location: indoor ? null : textOrNull(v.location), outdoorCapacity: indoor ? null : numberOrNull(v.outdoorCapacity),
      bookUntilHours: numberOrNull(v.bookUntilHours), cancelHours: numberOrNull(v.cancelHours),
      // Ages and weights come from the level now, and a season is handled by switching the type off.
      minAgeYears: null, maxRiderWeightKg: null, activeFrom: null, activeTo: null,
    };
  };
  /**
   * An outdoor ride on sale has to be bookable: places, a time slot, an open day and a coach. An inactive one may be saved unfinished,
   * but whatever times it has must still work. Everything missing is said at once, each under its own box.
   */
  const slotProblems = (v: Values, onSale: boolean): Problem[] => {
    if (!can('POST /ride-types/:/slot-schedule') || v.place === 'indoor' || (!onSale && !timed(v))) return [];
    const hours = (v.hours as Slot[] | undefined) ?? [];
    const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const found: Problem[] = [];
    const say = (field: string, message: string) => found.push({ field, message });
    if (!numberOrNull(v.outdoorCapacity)) say('outdoorCapacity', 'Give the capacity: how many riders fit.');
    if (!hours.length) say('hours', 'Add at least one time slot.');
    else if (hours.some((h) => !h.from || !h.to || h.from >= h.to)) say('hours', 'Each time slot must end after it starts.');
    else if (!hours.some((h) => mins(h.to) - mins(h.from) >= Number(v.durationMinutes))) say('hours', 'The ride is longer than the time slots.');
    if (!(v.weekdays as string[]).length) say('weekdays', 'Choose at least one open day.');
    if (!(v.coachIds as string[]).length) say('coachIds', 'Choose a coach: every ride needs one.');
    return found;
  };
  /** Saves the ride, then its time slots if it has (or had) any. */
  const saveRide = async (v: Values, save: () => Promise<{ id: string }>, had: boolean, saved: string, onSale: boolean) => {
    const problems = slotProblems(v, onSale);
    if (problems.length) throw new ApiError(400, 'The request is not valid.', problems);
    const { id } = await save();
    if (!can('POST /ride-types/:/slot-schedule') || v.place === 'indoor' || (!timed(v) && !had)) { toast(tr(saved)); return; }
    try {
      await post(`/ride-types/${id}/slot-schedule`, timed(v)
        ? { weekdays: (v.weekdays as string[]).map(Number), hours: v.hours, coachIds: v.coachIds }
        : { weekdays: [0], hours: [], coachIds: [] });
      toast(tr(saved));
    } catch (e) { toast(`The ride was saved, but its time slots were not: ${errorText(e)}`, true); }
  };
  const slotValues = (p: RideType['slotPlan']) => ({ hours: p?.hours ?? [], weekdays: (p?.weekdays ?? [0, 1, 2, 3, 4, 5, 6]).map(String), coachIds: p?.coachIds ?? [] });
  const pkgFields = [
    { name: 'name', label: 'Name', type: 'text', required: true }, { name: 'classes', label: 'No of Rides', type: 'number', required: true, min: 1 }, { name: 'price', label: 'Prices (AED, VAT included)', type: 'money', required: true },
    { name: 'discount', label: 'Discount (AED)', type: 'money', hint: 'Taken off the price when the package is sold.' },
    { name: 'validDays', label: 'Valid for (days)', type: 'number', min: 1, hint: 'Empty means the rides do not expire.' },
    { name: 'defaultRideTypeId', label: 'Default Ride Type', type: 'select', options: (rides.data?.rideTypes ?? []).filter((t) => t.active).map((t) => ({ value: t.id, label: t.name })), blank: 'None' },
    ...(SHOW.packageLevels ? [{ name: 'levels', label: 'Only for these levels (none ticked means any)', type: 'checks', options: opts(LEVELS) } as const] : []),
  ] as const;
  const inArena = (v: Values) => v.place === 'indoor';
  const outdoors = (v: Values) => v.place !== 'indoor';
  const timed = (v: Values) => outdoors(v) && ((v.hours as Slot[] | undefined)?.length ?? 0) > 0;
  const specific = (v: Values) => v.place !== 'indoor' || v.anyArena !== true;
  const more = (v: Values) => v.more === true;
  const rideFields: FieldDef[] = [
    { name: 'name', label: 'Ride', type: 'text', required: true },
    { name: 'price', label: 'Ride Rates (AED, VAT included)', type: 'money', required: true, hint: '0 means free.' },
    { name: 'durationMinutes', label: 'Ride Duration (minutes)', type: 'number', required: true, min: 1 },
    { name: 'discountPercent', label: 'Discount (%)', type: 'number', min: 0, max: 100, hint: 'Empty or 0 means no discount. Rides already booked keep their price.' },
    { name: 'place', label: 'Location', type: 'radio', options: [{ value: 'indoor', label: 'Arena' }, { value: 'outdoor', label: 'Outdoor' }] },
    { name: 'arenaIds', label: 'Arena ID(s)', type: 'multiselect', options: arenas.options, blank: 'Any arena', showIf: inArena },
    { name: 'location', label: 'Place name (optional)', type: 'text', showIf: outdoors, hint: 'If given, this ride is booked only into slots at that place.' },
    { name: 'outdoorCapacity', label: 'Capacity (riders)', type: 'number', min: 1, showIf: outdoors, required: can('POST /ride-types/:/slot-schedule') },
    ...(can('POST /ride-types/:/slot-schedule') ? [
      { name: 'hours', label: 'Time slots', type: 'slots', required: true, showIf: outdoors, none: 'No time slots: this ride cannot be booked.', first: 'Add time slot', hint: 'The booking calendar offers times as long as the ride within these. Rides with the same place name share them.' },
      { name: 'weekdays', label: 'Open days', type: 'checks', options: WEEKDAYS.map((d, i) => ({ value: String(i), label: d })), required: true, showIf: outdoors },
      { name: 'coachIds', label: 'Coach', type: 'multiselect', options: coaches.nameOptions, blank: 'Choose…', required: true, showIf: outdoors, hint: 'Several coaches take turns.' },
    ] satisfies FieldDef[] : []),
    ...(SHOW.rideLevels ? [
      { name: 'anyArena', label: 'Takes the level of the arena it is booked in', type: 'checkbox', showIf: inArena },
      { name: 'minLevel', label: 'Skill Level', type: 'select', options: opts(LEVELS), required: true, showIf: specific, hint: levelLine(level) },
    ] satisfies FieldDef[] : []),
    { name: 'packageAdjust', label: 'Package Adjust', type: 'number', min: 1, hint: 'Rides taken from a package for each booking of this ride. Empty means 1.' },
    ...(SHOW.rideExtras ? [{ name: 'ownPackageOnly', label: 'Needs its own package', type: 'checkbox', hint: 'Only a package whose Default Ride Type is this one can pay for it.' } satisfies FieldDef] : []),
    ...(SHOW.onePerRider ? [{ name: 'trial', label: 'One per rider', type: 'checkbox', hint: 'A rider can take it once. If it is free, the place is confirmed at once.' } satisfies FieldDef] : []),
  ];
  const rideExtra: FieldDef[] = !SHOW.rideExtras ? [] : [
    { name: 'more', label: 'More options', type: 'checkbox' },
    { name: 'bookUntilHours', label: 'Booking closes (hours before)', type: 'number', min: 0, showIf: more },
    { name: 'cancelHours', label: 'Free cancellation (hours before)', type: 'number', min: 0, showIf: more, hint: 'Empty uses the club rule. Weather cancellations never cost the rider.' },
  ];

  return (
    <>
      <PageHead title={scope === 'offers' ? 'Ride Types and Packages' : 'Payments'} sub={branch?.name} actions={can('POST /package-types') && tab === 'packages' ? <Btn kind="primary" onClick={() => setF('newPkg')}>New package</Btn> : can('POST /ride-types') && tab === 'rides' ? <Btn kind="primary" onClick={() => setF('newRide')}>New ride type</Btn> : undefined} />
      <div className="page">
        <Tabs tabs={([{ id: 'receipts', label: 'Receipts' }, { id: 'invoices', label: 'Invoices' }, { id: 'rides', label: 'Ride Types' }, { id: 'packages', label: 'Packages' }, { id: 'unpaid' as const, label: 'Outstanding payments' }, { id: 'refunds' as const, label: 'Pending refunds' }] as { id: typeof tab; label: string }[]).filter((t) => (scope === 'offers' ? ['rides', 'packages'] : ['receipts', 'invoices', 'unpaid', 'refunds']).includes(t.id) && can(TAB_NEEDS[t.id]!))} value={tab} onChange={setTab} />
        {tab === 'receipts' && <Card flex>
          <Load q={receipts}>{(d) => <>
            <Table rowKey={(r) => r.id} rows={d.receipts} empty="No receipts." onRow={(r) => setF({ receipt: r })} cols={[{ head: 'Payment ID', cell: (r) => <b>{r.number}</b> }, { head: 'Rider PackageID', cell: (r) => r.packageNumber ?? '—' }, { head: 'Rider', cell: (r) => r.riderName }, { head: 'Amt Received', cell: (r) => money(r.amountMinor, currency) }, { head: 'VAT', cell: (r) => money(r.vatMinor, currency) }, { head: 'Mode of Payment', cell: (r) => label(r.method) }, { head: 'Date', cell: (r) => fmtDateTime(r.issuedAt) }]} />
            <Pager offset={offset} page={25} total={d.total} onChange={setOffset} />
          </>}</Load></Card>}
        {tab === 'invoices' && <InvoicesTab />}
        {tab === 'packages' && <Load q={pkgs}>{(d) => {
          // What riders can buy, as price tiles; the cheapest class gets the tag.
          const on = d.packageTypes.filter((p) => p.active && p.classes > 0);
          const best = on.length > 1 ? on.reduce((m, p) => (p.priceMinor / p.classes < m.priceMinor / m.classes ? p : m)).id : null;
          return (
            <>
              <div className="plans">
                {on.map((p) => (
                  <button key={p.id} type="button" className={`plan${p.id === best ? ' best' : ''}`} onClick={can('PATCH /package-types/:') ? () => setF({ editPkg: p }) : undefined}>
                    <b className="plan-n">{p.name}</b>
                    <span className="plan-s">{p.validDays ? <>{p.validDays} {tr('days')}</> : tr('No expiry')} · {p.classes} {tr('rides')}{p.id === best ? ` · ${tr('best value')}` : ''}</span>
                    <span className="plan-p">{money(p.priceMinor - p.discountMinor, currency)}</span>
                  </button>
                ))}
              </div>
              <Card flex><Table rowKey={(p) => p.id} rows={d.packageTypes} onRow={can('PATCH /package-types/:') ? (p) => setF({ editPkg: p }) : undefined} empty="No packages yet. Add one per level, for example 10 beach rides." cols={[
                { head: 'Name', width: '1.4fr', cell: (p) => <b>{p.name}</b> }, { head: 'No of Rides', cell: (p) => p.classes }, { head: 'Prices', cell: (p) => <span style={{ whiteSpace: 'nowrap' }}>{money(p.priceMinor, currency)}</span> }, { head: 'Discount', cell: (p) => (p.discountMinor ? money(p.discountMinor, currency) : tr('None')) }, { head: 'Valid days', cell: (p) => p.validDays ?? tr('No expiry') }, { head: 'Default Ride Type', cell: (p) => rideName(p.defaultRideTypeId) }, { head: 'Pays for', width: '2fr', cell: (p) => { const use = paysFor(rides.data?.rideTypes ?? [], p); return <span>{use.yes}{use.no && <><br /><span className="sub">{tr('Not for')}: {use.no}</span></>}</span>; } },
                ...(SHOW.packageLevels ? [{ head: 'Level', width: '1.2fr', cell: (p: PackageType) => (p.levels.length ? p.levels.map(label).join(', ') : tr('Any level')) }] : []),
                { head: 'Status', cell: (p) => <Badge value={p.active ? 'active' : 'inactive'} /> },
                { head: '', right: true, cell: (p) => <More dots items={[can('PATCH /package-types/:') && { label: 'Edit', onClick: () => setF({ editPkg: p }) }]} /> },
              ]} /></Card>
            </>
          );
        }}</Load>}
        {tab === 'rides' && <Card flex><Load q={rides}>{(d) => <Table rowKey={(p) => p.id} rows={d.rideTypes} empty="No ride types yet. Add a trial ride first." cols={[{ head: 'Ride', cell: (p) => <b>{p.name}</b> }, { head: 'Ride Rates', cell: (p) => money(p.priceMinor, currency) }, { head: 'Ride Duration', cell: (p) => p.durationMinutes }, { head: 'Discount', cell: (p) => (p.discountPercent ? `${p.discountPercent}% · ${money(p.finalPriceMinor, currency)}` : tr('None')) }, { head: 'Location', cell: (p) => tr(p.inArena ? 'Arena' : 'Outdoor') }, { head: 'Arena ID(s)', width: '1.4fr', cell: (p) => (p.inArena ? p.arenaIds.map((id) => arenas.data?.arenas.find((a) => a.id === id)?.name ?? '').join(', ') || tr('Any arena') : p.location ?? '—') }, { head: 'Package Adjust', cell: (p) => p.packageAdjust }, { head: 'Status', cell: (p) => <Badge value={p.active ? 'active' : 'inactive'} /> }, { head: '', right: true, width: '0.8fr', cell: (p) => <span className="actions">{can('PATCH /ride-types/:') ? <Btn small onClick={() => { setLevel(p.minLevel); setF({ editRide: p }); }}>Edit</Btn> : null}</span> }]} />}</Load></Card>}
        {(tab === 'unpaid' || tab === 'refunds') && <MoneyDue view={tab} branchId={branchId} currency={currency} />}
      </div>

      {f === 'newPkg' && <FormDialog done="Package added" title="New package" onClose={() => setF(null)} onDone={reload} initial={{ levels: [] }} fields={[...pkgFields]} onSubmit={(v) => post('/package-types', { branchId, name: v.name, classes: Number(v.classes), priceMinor: toMinor(String(v.price)), ...pkgLimits(v) })} />}
      {typeof f === 'object' && f && 'editPkg' in f && <FormDialog done="Package updated" title={`Edit ${f.editPkg.name}`} onClose={() => setF(null)} onDone={reload} initial={{ ...asValues(f.editPkg, ['levels']), name: f.editPkg.name, classes: String(f.editPkg.classes), price: fromMinor(f.editPkg.priceMinor), discount: fromMinor(f.editPkg.discountMinor), validDays: f.editPkg.validDays ? String(f.editPkg.validDays) : '', defaultRideTypeId: f.editPkg.defaultRideTypeId ?? '', active: f.editPkg.active }} fields={[...pkgFields, { name: 'active', label: 'Status: active', type: 'checkbox' } as const]} onSubmit={(v) => api('PATCH', `/package-types/${f.editPkg.id}`, { name: v.name, classes: Number(v.classes), priceMinor: toMinor(String(v.price)), active: v.active === true, ...pkgLimits(v) })} />}
      {f === 'newRide' && <FormDialog title="New ride type" onClose={() => setF(null)} onDone={reload} onValues={watch} initial={{ minLevel: LEVELS[0], place: 'indoor', anyArena: true, arenaIds: [], ...slotValues(null) }} fields={[...rideFields, ...rideExtra]} onSubmit={(v) => saveRide(v, () => post<{ id: string }>('/ride-types', { branchId, ...given(rideBody(v)) }), false, 'Ride type added', true)} />}
      {typeof f === 'object' && f && 'editRide' in f && <FormDialog title={`Edit ${f.editRide.name}`} onClose={() => setF(null)} onDone={reload} onValues={watch} initial={{ ...asValues(f.editRide, ['bookUntilHours', 'cancelHours']), ...slotValues(f.editRide.slotPlan), place: f.editRide.inArena ? 'indoor' : 'outdoor', arenaIds: f.editRide.arenaIds, location: f.editRide.location ?? '', outdoorCapacity: f.editRide.outdoorCapacity ? String(f.editRide.outdoorCapacity) : '', name: f.editRide.name, anyArena: f.editRide.anyArena, trial: f.editRide.trial, price: fromMinor(f.editRide.priceMinor), durationMinutes: String(f.editRide.durationMinutes), discountPercent: f.editRide.discountPercent ? String(f.editRide.discountPercent) : '', packageAdjust: String(f.editRide.packageAdjust), ownPackageOnly: f.editRide.ownPackageOnly, minLevel: f.editRide.minLevel, active: f.editRide.active, more: f.editRide.bookUntilHours !== null || f.editRide.cancelHours !== null }} fields={[...rideFields, { name: 'active', label: 'Status: active', type: 'checkbox' }, ...rideExtra]} onSubmit={(v) => saveRide(v, () => api('PATCH', `/ride-types/${f.editRide.id}`, { ...rideBody(v), active: v.active === true }) as Promise<{ id: string }>, !!f.editRide.slotPlan, 'Ride type updated', v.active === true)} />}
      {typeof f === 'object' && f && 'receipt' in f && <ReceiptDialog r={f.receipt} manager={manager || approves} onClose={() => setF(null)} />}
      {typeof f === 'object' && f && 'paid' in f && <PaidReceipt id={f.paid} onClose={() => setF(null)} />}
    </>
  );
}

function ReceiptDialog({ r, manager, onClose }: { r: Receipt; manager: boolean; onClose: () => void }) {
  const { currency } = useBranch();
  const [adding, setAdding] = useState(false);
  const { can } = useAuth();
  const act = useAct();
  const q = useQuery<Receipt & { adjustments: Adj[] }>(`/receipts/${r.id}`);
  return (
    <Modal title={`Receipt ${r.number}`} onClose={onClose}>
      <Load q={q}>{(d) => <ReceiptSheet r={d} />}</Load>
      <Card title="Refunds and corrections" actions={can('POST /receipts/:/adjustments') ? <Btn small kind="primary" onClick={() => setAdding(true)}>Add</Btn> : undefined}>
        <Load q={q}>{(d) => <Table rowKey={(a) => a.id} rows={d.adjustments} empty="None." cols={[{ head: 'Kind', cell: (a) => label(a.kind) }, { head: 'Amount', cell: (a) => money(a.amountMinor, currency) }, { head: 'Reason', cell: (a) => a.reason }, { head: 'Status', cell: (a) => <Badge value={a.approvedBy ? 'approved' : 'awaiting_approval'} /> }, { head: '', right: true, cell: (a) => (can('POST /adjustments/:/approve') && !a.approvedBy ? <Btn small kind="primary" onClick={() => void act(() => post(`/adjustments/${a.id}/approve`), 'Adjustment approved').then((ok) => ok && q.reload())}>Approve</Btn> : null) }]} />}</Load>
      </Card>
      {adding && <FormDialog done="Refund or correction recorded" title="Refund or correction" onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); }} initial={{ kind: ADJUSTMENT_KINDS[0] }} fields={[{ name: 'kind', label: 'Kind', type: 'select', required: true, options: opts(ADJUSTMENT_KINDS) }, { name: 'amount', label: 'Amount (AED)', type: 'money', required: true, hint: manager ? undefined : 'Above the manager limit, a manager must approve it.' }, { name: 'reason', label: 'Reason', type: 'text', required: true }]} onSubmit={(v) => post(`/receipts/${r.id}/adjustments`, { kind: v.kind, amountMinor: toMinor(String(v.amount)), reason: v.reason })} />}
    </Modal>
  );
}
