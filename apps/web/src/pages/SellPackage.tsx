import { useState } from 'react';
import { post } from '../api/client';
import { OFFICE_METHODS } from '../constants';
import { tr } from '../i18n';
import { label, money, toMinor } from '../lib/format';
import type { PackageType, RideType } from '../lib/types';
import { errorText } from '../lib/useApi';
import { Btn, Modal } from '../ui/kit';

/** Selling a package in three taps: which one, how it is paid, and the confirmation that names the money taken. */
export function SellPackage({ rider, types, rides, currency, onClose, onSold }: {
  rider: { id: string; fullName: string }; types: PackageType[] | undefined; rides: RideType[]; currency: string;
  onClose: () => void; onSold: (packageId: string) => void;
}) {
  const [chosen, setChosen] = useState('');
  const [method, setMethod] = useState<string>(OFFICE_METHODS[0]);
  const [discount, setDiscount] = useState('');
  const [part, setPart] = useState('');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = (types ?? []).filter((t) => t.active);
  const pick = active.find((t) => t.id === chosen);
  const total = pick ? Math.max(0, pick.priceMinor - (discount === '' ? pick.discountMinor : toMinor(discount))) : 0;
  const paying = part === '' ? total : toMinor(part);
  const covers = (t: PackageType) => (t.coversRideTypeIds.length ? rides.filter((r) => t.coversRideTypeIds.includes(r.id)).map((r) => r.name).join(', ') : tr('Any ride'));

  async function sell() {
    setBusy(true);
    setError(null);
    try {
      const made = await post<{ id: string }>(`/riders/${rider.id}/packages`, { packageTypeId: chosen, method, ...(part === '' ? {} : { amountMinor: paying }), ...(discount === '' ? {} : { discountMinor: toMinor(discount) }) });
      onSold(made.id);
    } catch (e) { setError(errorText(e)); setBusy(false); }
  }

  return (
    <Modal title={`${tr('Sell package')}: ${rider.fullName}`} onClose={onClose}>
      <div className="form">
        <section className="step">
          <h3><i>1</i>{tr('Choose a package')}</h3>
          <div className="pick-grid" role="radiogroup" aria-label={tr('Choose a package')}>
            {active.map((t) => (
              <label key={t.id} className={`pick${t.id === chosen ? ' on' : ''}`}>
                <input type="radio" name="package" aria-label={t.name} checked={t.id === chosen} onChange={() => { setChosen(t.id); setPart(''); setDiscount(''); }} />
                <span className="pick-name">{t.name}</span>
                <span className="pick-price">{money(t.priceMinor - t.discountMinor, currency)}</span>
                <span className="sub">{t.classes} {tr('rides')}</span>
                <span className="sub">{covers(t)}</span>
              </label>
            ))}
          </div>
          {types && !active.length && <span className="sub">{tr('No packages on the price list yet.')}</span>}
        </section>
        <section className="step">
          <h3><i>2</i>{tr('Payment')}</h3>
          <div className="pay-chips" role="group" aria-label={tr('Paid by')}>
            {OFFICE_METHODS.map((m) => <button type="button" key={m} className={m === method ? 'on' : ''} aria-pressed={m === method} onClick={() => setMethod(m)}>{tr(label(m))}</button>)}
          </div>
          <label className="check"><input type="checkbox" checked={more} onChange={(e) => { setMore(e.target.checked); setPart(''); setDiscount(''); }} />{tr('Discount or part payment')}</label>
          {more && (
            <div className="plan-pair">
              <div className="field"><label htmlFor="s-discount">{tr('Discount (AED)')}</label><input id="s-discount" type="number" min={0} value={discount} onChange={(e) => setDiscount(e.target.value)} /></div>
              <div className="field"><label htmlFor="s-part">{tr('Paying now (AED)')}</label><input id="s-part" type="number" min={0} value={part} onChange={(e) => setPart(e.target.value)} /></div>
            </div>
          )}
        </section>
        <div className="sticky-foot">
          {pick && (
            <div className="sell-total">
              <span><span className="sub">{pick.name}</span></span>
              <span>{tr('Total')} <b>{money(total, currency)}</b></span>
              {paying < total && <span className="pack-due">{tr('Left to pay later')} <b>{money(total - paying, currency)}</b></span>}
            </div>
          )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" disabled={busy || !pick} onClick={() => void sell()}>{pick ? `${tr('Received')} ${money(paying, currency)}. ${tr('Sell')}` : tr('Sell')}</Btn>
        </div>
        </div>
      </div>
    </Modal>
  );
}
