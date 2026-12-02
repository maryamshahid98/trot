import { tr } from '../i18n';
import { useLevelLine } from '../lib/levelLimits';
import type { FieldDef } from '../ui/FormDialog';
import { useState } from 'react';
import { api, post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { ADJUSTMENT_KINDS, CLASS_FORMATS, LEVELS, MANAGER_ROLES } from '../constants';
import type { Role } from '../constants';
import { useBranch } from '../lib/branch';
import { fmtDateTime, label, money, toMinor, fromMinor } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import type { PackageType, Receipt, RideType } from '../lib/types';
import { FormDialog } from '../ui/FormDialog';
import { Badge, Btn, Card, Load, Pager, Modal, PageHead, Table, Tabs, useAct, More } from '../ui/kit';
import { PaidReceipt } from './ClassDialog';
import { MoneyDue } from './MoneyDue';
import { ReceiptSheet } from './ReceiptSheet';
import { opts, useArenas } from '../ui/pickers';
import { asValues, numberOrNull, textOrNull, given } from '../lib/form';
import type { Values } from '../ui/FormDialog';
import { ClassTypesTab, RatesDialog } from './Catalogue';
import { InvoicesTab } from './Invoices';

interface Adj { id: string; kind: string; amountMinor: number; reason: string; approvedBy: string | null; createdAt?: string }
type F = null | 'newPkg' | 'newRide' | { editPkg: PackageType } | { editRide: RideType } | { receipt: Receipt } | { ratesFor: RideType } | { paid: string };

/** What the server must let a person read for each tab to be worth showing. */
const TAB_NEEDS: Record<string, string> = { receipts: 'GET /receipts', invoices: 'GET /invoices', packages: 'GET /package-types', classes: 'GET /class-types', rides: 'GET /ride-types', unpaid: 'GET /bookings/money-due', refunds: 'GET /bookings/money-due' };

export function Money({ scope = 'finance' }: { scope?: 'finance' | 'offers' }) {
  const { user, can } = useAuth();
  const { branchId, branch, currency } = useBranch();
  const manager = MANAGER_ROLES.includes(user!.role as Role);
  const approves = can('POST /adjustments/:/approve');
  const [tab, setTab] = useState<'receipts' | 'invoices' | 'packages' | 'classes' | 'rides' | 'unpaid' | 'refunds'>(scope === 'offers' ? 'classes' : 'receipts');
  const [offset, setOffset] = useState(0);
  const [f, setF] = useState<F>(null);
  const receipts = useQuery<{ total: number; receipts: Receipt[] }>(branchId && tab === 'receipts' ? `/receipts${qs({ branchId, limit: 25, offset })}` : null);
  const pkgs = useQuery<{ packageTypes: PackageType[] }>(branchId && tab === 'packages' ? `/package-types${qs({ branchId, includeInactive: 'true' })}` : null);
  const rides = useQuery<{ rideTypes: RideType[] }>(branchId && tab === 'rides' ? `/ride-types${qs({ branchId, includeInactive: 'true' })}` : null);
  const reload = () => { receipts.reload(); pkgs.reload(); rides.reload(); setF(null); };

  const arenas = useArenas();
  const levelLine = useLevelLine(branchId);
  const [level, setLevel] = useState<string>(LEVELS[0]);
  const watch = (v: Values) => setLevel(String(v.minLevel));
  const allRides = useQuery<{ rideTypes: RideType[] }>(branchId && tab === 'packages' ? `/ride-types${qs({ branchId })}` : null);
  const pkgLimits = (v: Values) => ({ rideTypeIds: v.rideTypeIds ?? [], arenaIds: v.arenaIds ?? [], levels: v.levels ?? [], fromTime: textOrNull(v.fromTime), toTime: textOrNull(v.toTime), family: v.family === true });
  /** A ride that runs in any arena takes the arena's level, so it has no route or level of its own. */
  const rideBody = (v: Values) => {
    const any = v.anyArena === true;
    return {
      name: v.name, anyArena: any, trial: v.trial === true, arenaId: any ? null : textOrNull(v.arenaId), minLevel: any ? LEVELS[0] : v.minLevel,
      durationMinutes: Number(v.durationMinutes), capacity: Number(v.capacity), priceMinor: toMinor(String(v.price || 0)),
      bookUntilHours: numberOrNull(v.bookUntilHours), cancelHours: numberOrNull(v.cancelHours),
      // Ages and weights come from the level now, and a season is handled by switching the type off.
      minAgeYears: null, maxRiderWeightKg: null, activeFrom: null, activeTo: null,
    };
  };
  const pkgFields = [
    { name: 'name', label: 'Name', type: 'text', required: true }, { name: 'classes', label: 'Number of classes', type: 'number', required: true, min: 1 }, { name: 'price', label: 'Price (AED, VAT included)', type: 'money', required: true },
    { name: 'validDays', label: 'Valid for (days)', type: 'number', required: true, min: 1 }, { name: 'classFormats', label: 'Class types it covers', type: 'checks', options: opts(CLASS_FORMATS) },
    { name: 'rideTypeIds', label: 'Rides it covers (none unless ticked)', type: 'checks', options: (allRides.data?.rideTypes ?? []).map((t) => ({ value: t.id, label: t.name })) },
    { name: 'arenaIds', label: 'Only at these arenas (none ticked means any)', type: 'checks', options: arenas.options },
    { name: 'levels', label: 'Only for these levels (none ticked means any)', type: 'checks', options: opts(LEVELS) },
    { name: 'fromTime', label: 'Only sessions starting from', type: 'text', hint: '24-hour time such as 06:00. Empty means any time.' }, { name: 'toTime', label: 'and up to', type: 'text' },
    { name: 'family', label: 'Family package: riders with the same guardian may share it', type: 'checkbox' },
  ] as const;
  const specific = (v: Values) => v.anyArena !== true;
  const more = (v: Values) => v.more === true;
  const rideFields: FieldDef[] = [
    { name: 'name', label: 'Name', type: 'text', required: true },
    { name: 'anyArena', label: 'Runs in any arena, at that arena’s level', type: 'checkbox' },
    { name: 'trial', label: 'One per rider', type: 'checkbox', hint: 'A rider can take it once. If it is free, the place is confirmed at once.' },
    { name: 'arenaId', label: 'Route', type: 'select', options: arenas.options, blank: 'Chosen when scheduling', showIf: specific },
    { name: 'minLevel', label: 'Level', type: 'select', options: opts(LEVELS), required: true, showIf: specific, hint: levelLine(level) },
    { name: 'durationMinutes', label: 'Length (minutes)', type: 'number', required: true, min: 1 },
    { name: 'capacity', label: 'Riders', type: 'number', required: true, min: 1 },
    { name: 'price', label: 'Price (AED, VAT included)', type: 'money', required: true, hint: '0 means free.' },
  ];
  const rideExtra: FieldDef[] = [
    { name: 'more', label: 'More options', type: 'checkbox' },
    { name: 'bookUntilHours', label: 'Booking closes (hours before)', type: 'number', min: 0, showIf: more },
    { name: 'cancelHours', label: 'Free cancellation (hours before)', type: 'number', min: 0, showIf: more, hint: 'Empty uses the club rule. Weather cancellations never cost the rider.' },
  ];

  return (
    <>
      <PageHead title={scope === 'offers' ? 'Classes and prices' : 'Finance'} sub={branch?.name} actions={can('POST /package-types') && tab === 'packages' ? <Btn kind="primary" onClick={() => setF('newPkg')}>New package</Btn> : can('POST /ride-types') && tab === 'rides' ? <Btn kind="primary" onClick={() => setF('newRide')}>New ride type</Btn> : undefined} />
      <div className="page">
        <Tabs tabs={([{ id: 'receipts', label: 'Receipts' }, { id: 'invoices', label: 'Invoices' }, { id: 'classes', label: 'Class types' }, { id: 'rides', label: 'Ride types' }, { id: 'packages', label: 'Packages' }, { id: 'unpaid' as const, label: 'Outstanding payments' }, { id: 'refunds' as const, label: 'Pending refunds' }] as { id: typeof tab; label: string }[]).filter((t) => (scope === 'offers' ? ['classes', 'rides', 'packages'] : ['receipts', 'invoices', 'unpaid', 'refunds']).includes(t.id) && can(TAB_NEEDS[t.id]!))} value={tab} onChange={setTab} />
        {tab === 'receipts' && <Card flex>
          <Load q={receipts}>{(d) => <>
            <Table rowKey={(r) => r.id} rows={d.receipts} empty="No receipts." onRow={(r) => setF({ receipt: r })} cols={[{ head: 'Number', cell: (r) => <b>{r.number}</b> }, { head: 'Rider', cell: (r) => r.riderName }, { head: 'Amount', cell: (r) => money(r.amountMinor, currency) }, { head: 'VAT', cell: (r) => money(r.vatMinor, currency) }, { head: 'Method', cell: (r) => label(r.method) }, { head: 'Issued', cell: (r) => fmtDateTime(r.issuedAt) }]} />
            <Pager offset={offset} page={25} total={d.total} onChange={setOffset} />
          </>}</Load></Card>}
        {tab === 'invoices' && <InvoicesTab />}
        {tab === 'classes' && <ClassTypesTab manager={can('POST /class-types')} />}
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
                    <span className="plan-s">{p.validDays} {tr('days')} · {p.classes} {tr('classes')}{p.family ? ` · ${tr('family')}` : ''}{p.id === best ? ` · ${tr('best value')}` : ''}</span>
                    <span className="plan-p">{money(p.priceMinor, currency)}</span>
                  </button>
                ))}
              </div>
              <Card flex><Table rowKey={(p) => p.id} rows={d.packageTypes} onRow={can('PATCH /package-types/:') ? (p) => setF({ editPkg: p }) : undefined} empty="No packages yet. Add one per level, for example 10 group classes." cols={[
                { head: 'Package', width: '1.4fr', cell: (p) => <b>{p.name}</b> }, { head: 'Classes', cell: (p) => p.classes }, { head: 'Price', cell: (p) => money(p.priceMinor, currency) }, { head: 'Valid days', cell: (p) => p.validDays },
                { head: 'Covers', width: '1.6fr', cell: (p) => [...p.classFormats.map(label), p.rideTypeIds.length ? `${p.rideTypeIds.length} ride type(s)` : null, p.family ? 'family' : null, p.arenaIds.length ? 'some arenas' : null, p.levels.length ? p.levels.map(label).join('/') : null, p.fromTime || p.toTime ? `${p.fromTime ?? ''}–${p.toTime ?? ''}` : null].filter(Boolean).join(', ') },
                { head: 'Status', cell: (p) => <Badge value={p.active ? 'active' : 'inactive'} /> },
                { head: '', right: true, cell: (p) => <More dots items={[can('PATCH /package-types/:') && { label: 'Edit', onClick: () => setF({ editPkg: p }) }]} /> },
              ]} /></Card>
            </>
          );
        }}</Load>}
        {tab === 'rides' && <Card flex><Load q={rides}>{(d) => <Table rowKey={(p) => p.id} rows={d.rideTypes} empty="No ride types yet. Add a trial ride first." cols={[{ head: 'Ride', cell: (p) => <b>{p.name}</b> }, { head: 'Price', cell: (p) => money(p.priceMinor, currency) }, { head: 'Minutes', cell: (p) => p.durationMinutes }, { head: 'Riders', cell: (p) => p.capacity }, { head: 'Level', cell: (p) => label(p.minLevel) }, { head: 'Runs in', cell: (p) => (p.anyArena ? 'Any arena' : 'Its own route') }, { head: 'Status', cell: (p) => <Badge value={p.active ? 'active' : 'inactive'} /> }, { head: '', right: true, width: '0.8fr', cell: (p) => <span className="actions">{can('PATCH /ride-types/:') ? <Btn small onClick={() => { setLevel(p.minLevel); setF({ editRide: p }); }}>Edit</Btn> : null}<More items={[{ label: 'Rates', onClick: () => setF({ ratesFor: p }) }]} /></span> }]} />}</Load></Card>}
        {(tab === 'unpaid' || tab === 'refunds') && <MoneyDue view={tab} branchId={branchId} currency={currency} />}
      </div>

      {f === 'newPkg' && <FormDialog title="New package" onClose={() => setF(null)} onDone={reload} initial={{ classFormats: [CLASS_FORMATS[0]], rideTypeIds: [], arenaIds: [], levels: [] }} fields={[...pkgFields]} onSubmit={(v) => post('/package-types', { branchId, name: v.name, classes: Number(v.classes), priceMinor: toMinor(String(v.price)), validDays: Number(v.validDays), classFormats: v.classFormats, ...pkgLimits(v) })} />}
      {typeof f === 'object' && f && 'editPkg' in f && <FormDialog title={`Edit ${f.editPkg.name}`} onClose={() => setF(null)} onDone={reload} initial={{ ...asValues(f.editPkg, ['rideTypeIds', 'arenaIds', 'levels', 'fromTime', 'toTime', 'family']), name: f.editPkg.name, classes: String(f.editPkg.classes), price: fromMinor(f.editPkg.priceMinor), validDays: String(f.editPkg.validDays), classFormats: f.editPkg.classFormats, active: f.editPkg.active }} fields={[...pkgFields, { name: 'active', label: 'On sale', type: 'checkbox' } as const]} onSubmit={(v) => api('PATCH', `/package-types/${f.editPkg.id}`, { name: v.name, classes: Number(v.classes), priceMinor: toMinor(String(v.price)), validDays: Number(v.validDays), classFormats: v.classFormats, active: v.active === true, ...pkgLimits(v) })} />}
      {f === 'newRide' && <FormDialog title="New ride type" onClose={() => setF(null)} onDone={reload} onValues={watch} initial={{ minLevel: LEVELS[0] }} fields={[...rideFields, ...rideExtra]} onSubmit={(v) => post('/ride-types', { branchId, ...given(rideBody(v)) })} />}
      {typeof f === 'object' && f && 'editRide' in f && <FormDialog title={`Edit ${f.editRide.name}`} onClose={() => setF(null)} onDone={reload} onValues={watch} initial={{ ...asValues(f.editRide, ['arenaId', 'bookUntilHours', 'cancelHours']), name: f.editRide.name, anyArena: f.editRide.anyArena, trial: f.editRide.trial, price: fromMinor(f.editRide.priceMinor), durationMinutes: String(f.editRide.durationMinutes), capacity: String(f.editRide.capacity), minLevel: f.editRide.minLevel, active: f.editRide.active, more: f.editRide.bookUntilHours !== null || f.editRide.cancelHours !== null }} fields={[...rideFields, { name: 'active', label: 'Active (can be scheduled)', type: 'checkbox' }, ...rideExtra]} onSubmit={(v) => api('PATCH', `/ride-types/${f.editRide.id}`, { ...rideBody(v), active: v.active === true })} />}
      {typeof f === 'object' && f && 'ratesFor' in f && <RatesDialog ride={f.ratesFor} manager={can('POST /ride-types/:/rates')} onClose={() => setF(null)} onChanged={rides.reload} />}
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
        <Load q={q}>{(d) => <Table rowKey={(a) => a.id} rows={d.adjustments} empty="None." cols={[{ head: 'Kind', cell: (a) => label(a.kind) }, { head: 'Amount', cell: (a) => money(a.amountMinor, currency) }, { head: 'Reason', cell: (a) => a.reason }, { head: 'Status', cell: (a) => <Badge value={a.approvedBy ? 'approved' : 'awaiting_approval'} /> }, { head: '', right: true, cell: (a) => (can('POST /adjustments/:/approve') && !a.approvedBy ? <Btn small kind="primary" onClick={() => void act(() => post(`/adjustments/${a.id}/approve`), 'Approved').then((ok) => ok && q.reload())}>Approve</Btn> : null) }]} />}</Load>
      </Card>
      {adding && <FormDialog title="Refund or correction" onClose={() => setAdding(false)} onDone={() => { setAdding(false); q.reload(); }} initial={{ kind: ADJUSTMENT_KINDS[0] }} fields={[{ name: 'kind', label: 'Kind', type: 'select', required: true, options: opts(ADJUSTMENT_KINDS) }, { name: 'amount', label: 'Amount (AED)', type: 'money', required: true, hint: manager ? undefined : 'Above the manager limit, a manager must approve it.' }, { name: 'reason', label: 'Reason', type: 'text', required: true }]} onSubmit={(v) => post(`/receipts/${r.id}/adjustments`, { kind: v.kind, amountMinor: toMinor(String(v.amount)), reason: v.reason })} />}
    </Modal>
  );
}
