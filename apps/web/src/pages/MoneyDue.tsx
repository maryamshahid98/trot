import { useAuth } from '../auth/AuthContext';
import { useState } from 'react';
import { post } from '../api/client';
import { tr } from '../i18n';
import { fmtDateTime, fromMinor, label, money, toMinor } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import { Badge, Btn, Card, Load, Table, Paged } from '../ui/kit';
import { FormDialog } from '../ui/FormDialog';
import { PaidReceipt, TakePayment } from './ClassDialog';
import { PayPackage } from './PayPackage';

interface Owed { bookingId: string; riderName: string; title: string; startsAt: string; priceMinor: number; status: string; payAtSession: boolean; holdExpiresAt: string | null; seriesId: string | null }
interface Refund { bookingId: string; riderName: string; title: string; startsAt: string; cause: string | null; late: boolean; paidMinor: number; returnedMinor: number; dueMinor: number; receiptId: string; receiptNumber: string }
interface PackOwed { packageId: string; riderName: string; name: string; totalMinor: number; paidMinor: number; dueMinor: number }
interface Due { packages: PackOwed[]; packagesMinor: number; unpaid: Owed[]; unpaidMinor: number; refunds: Refund[]; refundMinor: number }

/** The desk's two money lists: what to collect, and what may have to be given back. */
export function MoneyDue({ view, branchId, currency }: { view: 'unpaid' | 'refunds'; branchId: string | null; currency: string }) {
  const { can } = useAuth();
  const q = useQuery<Due>(branchId ? `/bookings/money-due${qs({ branchId })}` : null);
  const [pay, setPay] = useState<Owed | null>(null);
  const [payPkg, setPayPkg] = useState<PackOwed | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [refund, setRefund] = useState<Refund | null>(null);
  const [keep, setKeep] = useState<Refund | null>(null);
  const done = () => { setRefund(null); setKeep(null); q.reload(); };

  const when = (x: Owed) => (x.status !== 'pending_office_payment' ? 'Now: already let in or marked absent' : x.payAtSession ? 'When the rider arrives' : x.holdExpiresAt ? `By ${fmtDateTime(x.holdExpiresAt)}` : '');

  return (
    <Card flex title={view === 'unpaid' ? 'Outstanding payments' : 'Pending refunds'}>
      <Load q={q}>{(d) => view === 'unpaid' ? (
        <>
          <p>{tr('Still to collect')}: <b>{money(d.unpaidMinor, currency)}</b></p>
          <div className="due-block"><Paged rows={d.unpaid}>{(shown) => <Table rowKey={(x) => x.bookingId} rows={shown} empty="Nothing is waiting to be paid." cols={[
            { head: 'Rider', cell: (x) => <b>{x.riderName}</b> }, { head: 'Ride', cell: (x) => <span>{x.title}<br /><span className="sub">{fmtDateTime(x.startsAt)}</span></span>, width: '1.4fr' },
            { head: 'Amount', cell: (x) => money(x.priceMinor, currency) }, { head: 'Status', cell: (x) => <Badge value={x.status} /> }, { head: 'Pay', cell: when, width: '1.3fr' },
            { head: '', right: true, cell: (x) => (can('POST /bookings/:/payment') ? <Btn small kind="primary" onClick={() => setPay(x)}>Take payment</Btn> : null) },
          ]} />}</Paged></div>
          {d.packages.length > 0 && <>
            <p>{tr('Package installments due')}: <b>{money(d.packagesMinor, currency)}</b></p>
            <Paged rows={d.packages}>{(shown) => <Table rowKey={(x) => x.packageId} rows={shown} empty="No installments are due." cols={[
              { head: 'Rider', cell: (x) => <b>{x.riderName}</b> }, { head: 'Package', cell: (x) => x.name, width: '1.4fr' },
              { head: 'Total', cell: (x) => money(x.totalMinor, currency) }, { head: 'Paid', cell: (x) => money(x.paidMinor, currency) }, { head: 'Balance due', cell: (x) => <b>{money(x.dueMinor, currency)}</b> },
              { head: '', right: true, cell: (x) => (can('POST /packages/:/payment') ? <Btn small kind="primary" onClick={() => setPayPkg(x)}>Take payment</Btn> : null) },
            ]} />}</Paged>
          </>}
        </>
      ) : (
        <>
          <p>{tr('Paid for cancelled bookings and not yet returned')}: <b>{money(d.refundMinor, currency)}</b></p>
          <Paged rows={d.refunds}>{(shown) => <Table rowKey={(x) => x.bookingId} rows={shown} empty="No refunds are waiting." cols={[
            { head: 'Rider', cell: (x) => <b>{x.riderName}</b> }, { head: 'Ride', cell: (x) => <span>{x.title}<br /><span className="sub">{fmtDateTime(x.startsAt)}</span></span>, width: '1.4fr' },
            { head: 'Cancelled', cell: (x) => <span>{x.cause === 'customer' ? 'By the family' : label(x.cause)}{x.late && <><br /><Badge value="Late" /></>}</span> },
            { head: 'Receipt', cell: (x) => x.receiptNumber }, { head: 'To decide', cell: (x) => <span><b>{money(x.dueMinor, currency)}</b>{x.returnedMinor > 0 && <><br /><span className="sub">{money(x.returnedMinor, currency)} returned</span></>}</span> },
            { head: '', right: true, width: '1.8fr', cell: (x) => <span className="actions">{can('POST /receipts/:/adjustments') && <Btn small kind="primary" onClick={() => setRefund(x)}>Refund or credit</Btn>}{can('POST /bookings/:/no-refund') && <Btn small onClick={() => setKeep(x)}>No refund</Btn>}</span> },
          ]} />}</Paged>
        </>
      )}</Load>
      {pay && <TakePayment b={{ id: pay.bookingId, riderName: pay.riderName, seriesId: pay.seriesId }} amountMinor={pay.priceMinor} onClose={() => setPay(null)} onPaid={(id) => { setPay(null); setReceipt(id); q.reload(); }} />}
      {payPkg && <PayPackage pkg={{ id: payPkg.packageId, name: `${payPkg.riderName} · ${payPkg.name}`, dueMinor: payPkg.dueMinor }} currency={currency} onClose={() => setPayPkg(null)} onDone={() => { setPayPkg(null); q.reload(); }} />}
      {receipt && <PaidReceipt id={receipt} onClose={() => setReceipt(null)} />}
      {refund && (
        <FormDialog done="Refund recorded" title={`Refund: ${refund.riderName}`} submit="Record it" onClose={() => setRefund(null)} onDone={done} initial={{ kind: 'refund', amount: fromMinor(refund.dueMinor), reason: 'Booking cancelled' }}
          fields={[
            { name: 'kind', label: 'What happens to the money', type: 'select', required: true, options: [{ value: 'refund', label: 'Refund it' }, { value: 'credit', label: 'Keep as account credit' }] },
            { name: 'amount', label: 'Amount (AED)', type: 'money', required: true, hint: 'Hand the money back at the desk, then record it here.' },
            { name: 'reason', label: 'Reason', type: 'text', required: true },
          ]}
          onSubmit={(v) => post(`/receipts/${refund.receiptId}/adjustments`, { kind: v.kind, amountMinor: toMinor(String(v.amount)), reason: v.reason })} />
      )}
      {keep && (
        <FormDialog done="Recorded as no refund" title={`No refund: ${keep.riderName}`} submit="Record no refund" onClose={() => setKeep(null)} onDone={done}
          fields={[{ name: 'reason', label: 'Reason', type: 'text', required: true, hint: 'For example: cancelled late, under the club rules.' }]} onSubmit={(v) => post(`/bookings/${keep.bookingId}/no-refund`, { reason: v.reason })} />
      )}
    </Card>
  );
}
