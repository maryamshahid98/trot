import { api, post } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { tr } from '../../i18n';
import { numberOrNull, textOrNull } from '../../lib/form';
import type { RiderDetail } from '../../lib/types';
import { useQuery } from '../../lib/useApi';
import { FormDialog } from '../../ui/FormDialog';
import type { FieldDef, Values } from '../../ui/FormDialog';
import { Btn, useAct, useToast } from '../../ui/kit';
import { contactFrom } from './contact';

/** A parent's account, as the desk may correct it. */
export interface ParentAccount { accountId: string; fullName: string | null; phone: string | null; email: string | null; loginAllowed: boolean }

const digits = (v: unknown) => textOrNull(v)?.replace(/[ ()-]/g, '') ?? null;
const adultOn = (dob: string) => { const d = new Date(dob); d.setUTCFullYear(d.getUTCFullYear() + 18); return d.getTime() <= Date.now(); };
const loginFields: FieldDef[] = [
  { name: 'phone', label: 'Mobile Number', type: 'tel' },
  { name: 'allowLogin', label: 'Allow Login Credentials', type: 'select', options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], required: true },
  { name: 'email', label: 'Email', type: 'email', hint: 'The sign-in email. If it changes, the old address is told and can no longer sign in.' },
];

/** Name, mobile number, email and login of a parent. Every child under them shows the change. */
export function EditParent({ riderId, parent, onClose, onDone }: { riderId: string; parent: ParentAccount; onClose: () => void; onDone: () => void }) {
  const { can } = useAuth();
  const act = useAct();
  return (
    <FormDialog title="Edit parent" onClose={onClose} onDone={onDone}
      initial={{ fullName: parent.fullName ?? '', phone: parent.phone ?? '', email: parent.email ?? '', allowLogin: parent.loginAllowed ? 'yes' : 'no' }}
      fields={[{ name: 'fullName', label: 'Name', type: 'text', required: true }, ...loginFields]}
      extra={can('POST /riders/:/login-email') && parent.loginAllowed && parent.email ? (
        <div><Btn small onClick={() => void act(() => post(`/riders/${riderId}/login-email`, { accountId: parent.accountId }), 'Login email sent')}>Send login email again</Btn></div>
      ) : null}
      onSubmit={(v) => api('PATCH', `/riders/${riderId}/account`, {
        accountId: parent.accountId, fullName: textOrNull(v.fullName) ?? undefined, phone: digits(v.phone), email: textOrNull(v.email), allowLogin: v.allowLogin === 'yes',
      })} />
  );
}

/** Edit rider, asking what the New rider form asks: an adult has their own contact and login, a child uses the parent's. */
export function EditRider({ rider, onClose, onDone, onEditParent }: { rider: RiderDetail; onClose: () => void; onDone: () => void; onEditParent: (p: ParentAccount) => void }) {
  const { can } = useAuth();
  const toast = useToast();
  const adult = adultOn(rider.dateOfBirth);
  const account = adult && can('PATCH /riders/:/account');
  const guardians = useQuery<{ guardians: ParentAccount[] }>(!adult && can('GET /riders/:/guardians') ? `/riders/${rider.id}/guardians` : null);
  const parent = guardians.data?.guardians[0];
  const more = (v: Values) => v.more === true;
  const initial: Values = {
    fullName: rider.fullName, dateOfBirth: rider.dateOfBirth, weightKg: rider.weightKg ? String(rider.weightKg) : '',
    phone: rider.phone ?? '', email: rider.loginEmail ?? rider.email ?? '', allowLogin: rider.accountId && rider.loginAllowed ? 'yes' : 'no',
    // A child with none yet starts with the parent's, in view, to keep or change before saving.
    ecName: rider.emergencyContact?.name ?? parent?.fullName ?? '', ecPhone: rider.emergencyContact?.phone ?? parent?.phone ?? '', medicalNotes: rider.medicalNotes ?? '', allergies: rider.allergies ?? '',
    heightCm: rider.heightCm ? String(rider.heightCm) : '', ridingExperience: rider.ridingExperience ?? '', preferences: rider.preferences ?? '', restrictions: rider.restrictions ?? '',
  };
  const details: FieldDef[] = [
    { name: 'medicalNotes', label: 'Medical notes', type: 'textarea' }, { name: 'allergies', label: 'Allergies', type: 'textarea' },
    { name: 'heightCm', label: 'Height (cm)', type: 'number', min: 50 }, { name: 'ridingExperience', label: 'Riding experience', type: 'textarea' },
    { name: 'preferences', label: 'Preferences', type: 'textarea' }, { name: 'restrictions', label: 'Restrictions', type: 'textarea' },
  ];
  const fields: FieldDef[] = [
    { name: 'fullName', label: 'Name', type: 'text', required: true },
    { name: 'dateOfBirth', label: 'Date of birth', type: 'date', required: true },
    { name: 'weightKg', label: 'Weight (kg)', type: 'number', min: 10, hint: 'Needed to choose a suitable horse.' },
    ...(account ? loginFields : []),
    { name: 'ecName', label: 'Emergency contact name', type: 'text', hint: adult ? undefined : 'Needed before a child can be booked.' }, { name: 'ecPhone', label: 'Emergency contact phone', type: 'tel' },
    { name: 'more', label: 'More details', type: 'checkbox' },
    ...details.map((f) => ({ ...f, showIf: more })),
  ];
  return (
    // Drawn again once the parent is read, so their details can fill the empty emergency contact.
    <FormDialog key={parent?.accountId ?? 'own'} title="Edit rider" onClose={onClose} onDone={onDone} initial={initial} fields={fields}
      intro={!adult && parent ? (
        <div className="note parent-line">
          <span><span className="sub">{tr('Parent')}</span><br /><b>{parent.fullName}</b> · {[parent.phone, parent.email].filter(Boolean).join(' · ')}</span>
          {can('PATCH /riders/:/account') && <Btn small onClick={() => onEditParent(parent)}>Edit parent</Btn>}
        </div>
      ) : null}
      onSubmit={async (v) => {
        // The account first: if the email is taken, nothing has changed yet.
        const mail = textOrNull(v.email);
        const allowLogin = v.allowLogin === 'yes';
        // Someone without an account gets one only when their email or login is changed here, not by editing anything else.
        if (account && (rider.accountId || allowLogin || (mail ?? '') !== (rider.email ?? ''))) {
          await api('PATCH', `/riders/${rider.id}/account`, {
            ...(rider.accountId ? { accountId: rider.accountId } : {}), fullName: textOrNull(v.fullName) ?? undefined, phone: digits(v.phone), email: mail, allowLogin,
          });
        }
        await api('PATCH', `/riders/${rider.id}`, {
          fullName: v.fullName, dateOfBirth: v.dateOfBirth, weightKg: numberOrNull(v.weightKg),
          ...(account ? { phone: digits(v.phone), email: mail } : {}),
          emergencyContact: contactFrom(v.ecName, v.ecPhone), medicalNotes: v.medicalNotes || null, allergies: v.allergies || null,
          heightCm: numberOrNull(v.heightCm), ridingExperience: textOrNull(v.ridingExperience), preferences: textOrNull(v.preferences), restrictions: textOrNull(v.restrictions),
        });
        toast('Saved');
      }} />
  );
}
