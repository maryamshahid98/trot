import { Select } from '../ui/Select';
import { useState } from 'react';
import { post } from '../api/client';
import { BOOKING_STATUS, PAY_WITH } from '../constants';
import { tr } from '../i18n';
import { takesRide } from '../lib/packageRides';
import { fmtDate, fmtDateTime, fmtTime, money } from '../lib/format';
import { errorText, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { Badge, Btn, Modal, useToast } from '../ui/kit';

interface Pkg { id: string; status: string; name: string; balance: number; coversRideTypeIds: string[] }
interface Day { date: string; occurrenceId: string | null; startsAt: string | null; state: 'available' | 'full' | 'blocked' | 'no_session'; reasons: { message: string }[] }
interface Result { occurrenceId: string; status: string; message?: string; problems?: { message: string }[] }

const WEEKS = [1, 2, 3, 4, 6, 8, 12];
const STATE_LABEL = { available: 'Available', full: 'Full', blocked: 'Cannot book', no_session: 'Not scheduled' } as const;
const RESULT_LABEL: Record<string, string> = { confirmed: 'Booked', pending_office_payment: 'Held: pay at the office', waitlisted: 'On the waitlist', in_review: 'In review: held while the club checks', failed: 'Not booked' };

/** Books one rider into a session, on its own or on the same day and time for several weeks. Used by families and by the front desk. */
export function BookDialog({ occ, rider, onClose, onDone }: { occ: Occurrence; rider: { id: string; fullName: string }; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const pkgs = useQuery<{ packages: Pkg[] }>(`/riders/${rider.id}/packages`);
  const [pay, setPay] = useState<string>(PAY_WITH.OFFICE);
  const [weeks, setWeeks] = useState(1);
  const [payAtSession, setPayAtSession] = useState(false);
  const [days, setDays] = useState<Day[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [results, setResults] = useState<Result[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payment = pay === PAY_WITH.OFFICE ? { payWith: PAY_WITH.OFFICE, payAtSession } : { payWith: PAY_WITH.PACKAGE, packageId: pay };
  const usable = (pkgs.data?.packages ?? []).filter((p) => p.status === 'active' && takesRide(p, occ.rideTypeId));

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  const bookOne = () => run(async () => {
    const r = await post<{ status: string; position?: number; holdExpiresAt?: string | null }>('/bookings', { occurrenceId: occ.id, riderId: rider.id, ...payment });
    if (r.status === 'in_review') toast(`In review: the place is held until ${fmtDateTime(r.holdExpiresAt)} while the club checks ${rider.fullName}'s documents.`);
    else if (r.status === 'waitlisted') toast(`Full: ${rider.fullName} is number ${r.position} on the waitlist`);
    else if (r.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT) toast(payAtSession ? `Place kept for ${rider.fullName}. Pay at the office when you arrive.` : `Place held for ${rider.fullName}${r.holdExpiresAt ? ` until ${fmtTime(r.holdExpiresAt)}` : ''}. Payment at the office confirms it.`);
    else if (r.status === 'never') return;
    else toast(`${rider.fullName} is booked`);
    onDone();
  });
  const look = () => run(async () => {
    const r = await post<{ dates: Day[] }>('/bookings/series/preview', { occurrenceId: occ.id, riderId: rider.id, weeks, ...payment });
    setDays(r.dates);
    setChosen(r.dates.filter((d) => d.state === 'available' && d.occurrenceId).map((d) => d.occurrenceId!));
  });
  const bookMany = () => run(async () => {
    setResults((await post<{ results: Result[] }>('/bookings/series', { occurrenceIds: chosen, riderId: rider.id, ...payment })).results);
  });
  const dateOf = (id: string) => days?.find((d) => d.occurrenceId === id)?.date ?? '';

  return (
    <Modal title={`${tr('Book')} ${rider.fullName}`} onClose={results ? onDone : onClose}>
      <div className="form">
        <p className="sub">{occ.title} · {fmtDate(occ.startsAt)}, {fmtTime(occ.startsAt)} · {occ.arenaName}</p>
        {results ? (
          <>
            {results.map((r) => (
              <div className="note" key={r.occurrenceId}>
                <b>{dateOf(r.occurrenceId)}</b> · {tr(RESULT_LABEL[r.status] ?? r.status)}
                {r.status === 'failed' && <><br />{r.problems?.map((p) => p.message).join(' ') || r.message}</>}
              </div>
            ))}
            <div className="form-actions"><Btn kind="primary" onClick={onDone}>Done</Btn></div>
          </>
        ) : (
          <>
            <div className="field">
              <label htmlFor="bk-pay">{tr('Payment')}</label>
              <Select id="bk-pay" value={pay} onChange={(e) => { setPay(e.target.value); setDays(null); }}>
                <option value={PAY_WITH.OFFICE}>{tr('Pay at the office')}</option>
                {usable.map((p) => <option key={p.id} value={p.id}>{`${tr('Package')}: ${p.name} (${p.balance})`}</option>)}
              </Select>
            </div>
            {pay === PAY_WITH.OFFICE && occ.priceMinor > 0 && (
              <div className="field">
                <label htmlFor="bk-when">{tr('When will you pay?')}</label>
                <Select id="bk-when" value={payAtSession ? 'each' : 'now'} onChange={(e) => setPayAtSession(e.target.value === 'each')}>
                  <option value="now">{tr('Everything now, at the office')}</option>
                  <option value="each">{tr('At each session, when it starts')}</option>
                </Select>
                <span className="hint">{`${money(occ.priceMinor)} ${tr('for each date')}${weeks > 1 ? `, ${money(occ.priceMinor * (days ? chosen.length : weeks))} ${tr('in total')}` : ''}`}</span>
              </div>
            )}
            <div className="field">
              <label htmlFor="bk-weeks">{tr('Repeat every week')}</label>
              <Select id="bk-weeks" value={weeks} onChange={(e) => { setWeeks(Number(e.target.value)); setDays(null); }}>
                {WEEKS.map((n) => <option key={n} value={n}>{n === 1 ? tr('Just this date') : `${n} ${tr('weeks')}`}</option>)}
              </Select>
            </div>
            {days?.map((d) => {
              const can = !!d.occurrenceId && (d.state === 'available' || d.state === 'full');
              return (
                <div className="note" key={d.date}>
                  <label className="check">
                    <input type="checkbox" disabled={!can} checked={!!d.occurrenceId && chosen.includes(d.occurrenceId)}
                      onChange={() => setChosen((c) => (c.includes(d.occurrenceId!) ? c.filter((x) => x !== d.occurrenceId) : [...c, d.occurrenceId!]))} />
                    <b>{fmtDate(`${d.date}T12:00:00Z`)}</b>&nbsp;<Badge value={STATE_LABEL[d.state]} />{can && <>&nbsp;<span className="sub">{occ.priceMinor ? money(occ.priceMinor) : tr('No charge')}</span></>}
                  </label>
                  {d.reasons.length > 0 && d.state === 'available' && <span className="sub">{d.reasons.map((r) => r.message).join(' ')}</span>}
                  {d.state === 'blocked' && <span className="sub">{d.reasons.map((r) => r.message).join(' ')}</span>}
                </div>
              );
            })}
            {error && <div className="error" role="alert">{error}</div>}
            <div className="form-actions">
              <Btn onClick={onClose}>Cancel</Btn>
              {weeks === 1 ? <Btn kind="primary" disabled={busy} onClick={() => void bookOne()}>Book</Btn>
                : !days ? <Btn kind="primary" disabled={busy} onClick={() => void look()}>Check dates</Btn>
                : <Btn kind="primary" disabled={busy || !chosen.length} onClick={() => void bookMany()}>{`${tr('Book')} ${chosen.length}`}</Btn>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
