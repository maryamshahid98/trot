import { useRef, useState } from 'react';
import { ApiError, post } from '../../api/client';
import { LEVELS } from '../../constants';
import { tr } from '../../i18n';
import { useBranch } from '../../lib/branch';
import { errorText, qs, useQuery } from '../../lib/useApi';
import { DateField } from '../../ui/DateField';
import { Btn, Modal, useToast } from '../../ui/kit';
import { opts } from '../../ui/pickers';
import { Select } from '../../ui/Select';

interface Person { fullName: string; dateOfBirth: string; weightKg: string; level: string }
interface Customer { id: string; fullName: string; email: string | null; phone: string | null; riders: { fullName: string }[] }

const NOBODY: Person = { fullName: '', dateOfBirth: '', weightKg: '', level: 'beginner' };
const yearsOld = (dob: string) => {
  const d = new Date(`${dob}T00:00:00Z`);
  const n = new Date();
  const had = n.getUTCMonth() > d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() >= d.getUTCDate());
  return n.getUTCFullYear() - d.getUTCFullYear() - (had ? 0 : 1);
};
const digits = (s: string) => s.replace(/[ ()-]/g, '');
const complete = (p: Person, named = true) => (!named || p.fullName.trim()) && p.dateOfBirth && p.weightKg;

function Text({ id, label, value, onChange, type = 'text', hint }: { id: string; label: string; value: string; onChange: (v: string) => void; type?: string; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{tr(label)}</label>
      <input id={id} type={type} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="hint">{tr(hint)}</span>}
    </div>
  );
}

/** Date of birth, weight and starting level: what is asked of everyone who rides. */
function Riding({ id, person, onChange }: { id: string; person: Person; onChange: (p: Person) => void }) {
  return (
    <>
      <div className="field"><label htmlFor={`${id}-dob`}>{tr('Date of birth')} *</label><DateField id={`${id}-dob`} type="date" value={person.dateOfBirth} onChange={(e) => onChange({ ...person, dateOfBirth: e.target.value })} /></div>
      <Text id={`${id}-kg`} type="number" label="Weight (kg) *" value={person.weightKg} onChange={(weightKg) => onChange({ ...person, weightKg })} />
      <div className="field">
        <label htmlFor={`${id}-level`}>{tr('Skill Level')} *</label>
        <Select id={`${id}-level`} value={person.level} onChange={(e) => onChange({ ...person, level: e.target.value })}>
          {opts(LEVELS).map((o) => <option key={o.value} value={o.value}>{tr(o.label)}</option>)}
        </Select>
      </div>
    </>
  );
}

function Contact({ phone, email, login, onChange }: { phone: string; email: string; login: string; onChange: (v: { phone?: string; email?: string; login?: string }) => void }) {
  return (
    <>
      <Text id="nr-phone" type="tel" label="Mobile Number *" value={phone} onChange={(v) => onChange({ phone: v })} />
      <div className="field">
        <label htmlFor="nr-login">{tr('Allow Login Credentials')}</label>
        <Select id="nr-login" value={login} onChange={(e) => onChange({ login: e.target.value })}><option value="yes">{tr('Yes')}</option><option value="no">{tr('No')}</option></Select>
      </div>
      <div className="wide-field"><Text id="nr-email" type="email" label={login === 'yes' ? 'Email *' : 'Email'} value={email} onChange={(v) => onChange({ email: v })} hint={login === 'yes' ? 'They sign in online with this email.' : undefined} /></div>
    </>
  );
}

/** One window for both: an adult who rides, or a parent with their children. The choice at the top decides what is asked. */
export function NewRider({ onClose, onDone }: { onClose: () => void; onDone: (riderId: string) => void }) {
  const { branchId } = useBranch();
  const toast = useToast();
  const [kind, setKind] = useState<'adult' | 'family'>('adult');
  const [adult, setAdult] = useState<Person>(NOBODY);
  const [contact, setContact] = useState({ phone: '', email: '', login: 'yes' });
  const [onFile, setOnFile] = useState(false);
  const [search, setSearch] = useState('');
  const [parent, setParent] = useState<Customer | null>(null);
  const [parentName, setParentName] = useState('');
  const [rides, setRides] = useState(false);
  const [own, setOwn] = useState<Person>(NOBODY);
  const [children, setChildren] = useState<(Person & { key: number })[]>([{ ...NOBODY, key: 0 }]);
  const nextKey = useRef(1);
  // Set when the server says a name and birth date exist: saving the same answers again then means "a different person".
  const duplicate = useRef('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = useQuery<{ customers: Customer[] }>(kind === 'family' && onFile && !parent && search.trim().length >= 2 ? `/accounts/customers${qs({ branchId, q: search.trim() })}` : null);
  const family = kind === 'family';

  /** A parent who rides may be added with no child: a child box left empty is then not a child. */
  const kids = () => children.filter((k) => !(rides && !k.fullName.trim() && !k.dateOfBirth && !k.weightKg));

  function problem(): string | null {
    const missing = 'Please fill in every field marked with a star.';
    if (!family) {
      if (!complete(adult) || !contact.phone.trim() || (contact.login === 'yes' && !contact.email.trim())) return missing;
      return yearsOld(adult.dateOfBirth) < 18 ? 'This rider is under 18. Choose "Parent with children".' : null;
    }
    if (onFile && !parent) return 'Find and choose the parent first.';
    if (!onFile && (!parentName.trim() || !contact.phone.trim() || (contact.login === 'yes' && !contact.email.trim()))) return missing;
    if (kids().some((k) => !complete(k)) || (rides && !complete(own, false))) return missing;
    return null;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const wrong = problem();
    if (wrong) { setError(tr(wrong)); return; }
    const email = contact.email.trim();
    const person = (p: Person) => ({ dateOfBirth: p.dateOfBirth, weightKg: Number(p.weightKg), level: p.level });
    const body = family
      ? {
        branchId,
        parent: onFile ? { accountId: parent!.id } : { name: parentName.trim(), phone: digits(contact.phone), allowLogin: contact.login === 'yes', ...(email ? { email } : {}) },
        children: kids().map((k) => ({ fullName: k.fullName.trim(), ...person(k) })),
        ...(rides ? { parentRides: person(own) } : {}),
      }
      : { branchId, fullName: adult.fullName.trim(), ...person(adult), phone: digits(contact.phone), allowLogin: contact.login === 'yes', isWalkIn: !email, ...(email ? { email } : {}) };
    const same = JSON.stringify(body);
    setBusy(true);
    setError(null);
    try {
      const confirmDuplicate = duplicate.current === same;
      if (family) {
        const made = await post<{ riderIds: string[] }>('/riders/families', { ...body, confirmDuplicate });
        toast(`${made.riderIds.length} ${made.riderIds.length === 1 ? 'rider' : 'riders'} added`);
        onDone(made.riderIds[0]!);
      } else {
        const made = await post<{ id: string }>('/riders', { ...body, confirmDuplicate });
        onDone(made.id);
      }
    } catch (err) {
      const twice = err instanceof ApiError && err.status === 409 && /already exists/.test(err.message);
      if (twice) duplicate.current = same;
      setError(twice ? `${errorText(err)} ${tr('Press Save again to add them anyway.')}` : errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="New rider" onClose={onClose} wide>
      <form className="form new-rider" onSubmit={save} noValidate>
        <fieldset className="choices">
          <legend>{tr('Who is this for?')}</legend>
          {([['adult', 'Adult rider', 'Rides themselves. Own contact, date of birth and skill.'], ['family', 'Parent with children', 'The parent gives the contact. Each child is a rider.']] as const).map(([value, title, text]) => (
            <label key={value} className={`choice${kind === value ? ' on' : ''}`}>
              <input type="radio" name="kind" checked={kind === value} onChange={() => { setKind(value); setError(null); }} />
              <span><b>{tr(title)}</b><span className="sub">{tr(text)}</span></span>
            </label>
          ))}
        </fieldset>

        {!family && (
          <div className="grid-fields">
            <div className="wide-field"><Text id="nr-name" label="Name *" value={adult.fullName} onChange={(fullName) => setAdult({ ...adult, fullName })} /></div>
            <Riding id="nr-adult" person={adult} onChange={setAdult} />
            <Contact {...contact} onChange={(v) => setContact({ ...contact, ...v })} />
          </div>
        )}

        {family && (
          <>
            <div className="section-head">
              <h3 className="card-title">{tr('Parent')}</h3>
              <div className="inline-radios">
                <label className="check"><input type="radio" name="onfile" checked={!onFile} onChange={() => setOnFile(false)} />{tr('New parent')}</label>
                <label className="check"><input type="radio" name="onfile" checked={onFile} onChange={() => setOnFile(true)} />{tr('Existing parent')}</label>
              </div>
            </div>
            {!onFile && (
              <div className="grid-fields">
                <div className="wide-field"><Text id="nr-parent" label="Parent name *" value={parentName} onChange={setParentName} /></div>
                <Contact {...contact} onChange={(v) => setContact({ ...contact, ...v })} />
              </div>
            )}
            {onFile && parent && (
              <div className="note picked"><span><b>{parent.fullName}</b> · {parent.phone ?? parent.email}{parent.riders.length > 0 && <><br /><span className="sub">{tr('Riders')}: {parent.riders.map((r) => r.fullName).join(', ')}</span></>}</span><Btn small onClick={() => setParent(null)}>Change</Btn></div>
            )}
            {onFile && !parent && (
              <>
                <Text id="nr-find" label="Find the parent by name, mobile number or email" value={search} onChange={setSearch} />
                {found.data && (
                  <div className="found">
                    {found.data.customers.map((c) => <button type="button" key={c.id} onClick={() => setParent(c)}><b>{c.fullName}</b><span className="sub">{c.phone ?? c.email}{c.riders.length ? ` · ${c.riders.map((r) => r.fullName).join(', ')}` : ''}</span></button>)}
                    {!found.data.customers.length && <span className="sub">{tr('Nobody matches. Choose "New parent".')}</span>}
                  </div>
                )}
              </>
            )}

            <label className="check"><input type="checkbox" checked={rides} onChange={(e) => setRides(e.target.checked)} />{tr('Parent also rides')}</label>
            {rides && <div className="grid-fields three"><Riding id="nr-own" person={own} onChange={setOwn} /></div>}

            <div className="section-head"><h3 className="card-title">{tr('Children (under 18)')}</h3></div>
            {rides && <span className="hint">{tr('To add only the parent, leave the child empty.')}</span>}
            {children.map((k, i) => {
              const change = (p: Person) => setChildren(children.map((x) => (x.key === k.key ? { ...p, key: k.key } : x)));
              return (
                <div className="child" key={k.key}>
                  <div className="child-name">
                    <Text id={`nr-child${k.key}`} label={`${tr('Child')} ${i + 1}: ${tr('Name')} *`} value={k.fullName} onChange={(fullName) => change({ ...k, fullName })} />
                    {children.length > 1 && <Btn small kind="danger" onClick={() => setChildren(children.filter((x) => x.key !== k.key))}>Remove</Btn>}
                  </div>
                  <div className="grid-fields three"><Riding id={`nr-child${k.key}`} person={k} onChange={change} /></div>
                </div>
              );
            })}
            <div><Btn small onClick={() => setChildren([...children, { ...NOBODY, key: nextKey.current++ }])}>Add another child</Btn></div>
          </>
        )}

        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions">
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
        </div>
      </form>
    </Modal>
  );
}
