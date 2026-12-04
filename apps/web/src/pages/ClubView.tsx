import type { ReactNode } from 'react';
import { tr } from '../i18n';
import { Avatar, Btn } from '../ui/kit';

interface Club { name: string; taxNumber: string | null; address: string | null; phone: string | null; email: string | null; logoUrl: string | null }
interface Site { name: string; timeZone?: string; currency?: string; location?: string | null }

/** A detail with nothing in it says so in a quiet voice, so it is clear what can still be filled in. */
const val = (v: ReactNode): ReactNode => (v === null || v === undefined || v === '' ? <span className="dash">{tr('Not added yet')}</span> : v);
const placeholder = (name: string) => !name.trim() || name.trim().startsWith('[');

/** The club, with only what the club itself fills in: its name, its tax number and how to reach it. */
export function ClubView({ club, site, canEditClub, onEditClub, onLogo }: {
  club: Club; site: Site | undefined; canEditClub: boolean; onEditClub: () => void; onLogo: (file: File) => void;
}) {
  const unnamed = placeholder(club.name);
  const where = [site?.name, site?.currency, site?.timeZone?.replace('_', ' ')].filter(Boolean).join(' · ');
  return (
    <>
      <section className="card club-head">
        {club.logoUrl ? <img className="club-logo" src={club.logoUrl} alt={tr('Club logo')} /> : <Avatar name={unnamed ? 'T' : club.name} />}
        <div className="club-name">
          <h2 className="club-title">{unnamed ? tr('Add your club name') : club.name}</h2>
          <span className="sub">{unnamed ? tr('It appears on receipts, invoices and emails.') : where}</span>
        </div>
        <div className="actions">
          {canEditClub && <label className="btn2 small" htmlFor="logo-file">{tr('Change logo')}<input id="logo-file" className="visually-hidden" type="file" accept="image/png,image/jpeg" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) onLogo(file); }} /></label>}
          {canEditClub && <Btn small kind={unnamed ? 'primary' : 'plain'} onClick={onEditClub}>{unnamed ? 'Add club name' : 'Edit'}</Btn>}
        </div>
      </section>
      {!canEditClub && <p className="sub">{tr('Only an owner or a manager can change the club’s details.')}</p>}
      <section className="card rule-card">
        <div className="card-head"><div><h2 className="card-title">{tr('Details')}</h2><span className="sub">{tr('Printed on receipts and invoices, and shown to riders and parents.')}</span></div>{canEditClub && <Btn small onClick={onEditClub}>Edit</Btn>}</div>
        <ul className="rule-list">
          <li><span className="rule-t"><b>{tr('Tax registration number (TRN)')}</b></span><span className="club-v">{val(club.taxNumber)}</span></li>
          <li><span className="rule-t"><b>{tr('Address')}</b></span><span className="club-v">{val(club.address)}</span></li>
          <li><span className="rule-t"><b>{tr('Location')}</b></span><span className="club-v">{val(site?.location)}</span></li>
          <li><span className="rule-t"><b>{tr('Phone')}</b></span><span className="club-v">{val(club.phone)}</span></li>
          <li><span className="rule-t"><b>{tr('Email')}</b></span><span className="club-v">{val(club.email)}</span></li>
        </ul>
      </section>
    </>
  );
}
