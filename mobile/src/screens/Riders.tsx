import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { errorText, post } from '../api';
import { Icon, ICON } from '../Icon';
import { tr } from '../i18n';
import { color, font } from '../theme';
import type { Mine } from '../types';
import type { Query } from '../useQuery';
import { Btn, ErrorText, Field, Popup, ResultRow, Sheet, Success, Text, initials } from '../ui';

/** A rider's age in whole years from a date like 2016-05-30. */
export const ageOf = (dob?: string): number | null => {
  if (!dob) return null;
  const d = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  let a = now.getUTCFullYear() - d.getUTCFullYear();
  if (now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate())) a -= 1;
  return a;
};
const cap = (s?: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ') : '');
/** What the club's review of a rider means to a family. */
export const waiting = (r: Mine) => r.status === 'pending_review' || r.status === 'draft';
const statusText = (r: Mine) => (waiting(r) ? tr('Waiting for the club to approve') : r.status === 'active' ? tr('Active') : cap(r.status));

/** Types 2016-05-30 for you: digits only, the dashes go in by themselves. */
const dateInput = (t: string) => {
  const d = t.replace(/\D/g, '').slice(0, 8);
  return d.length > 6 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : d.length > 4 ? `${d.slice(0, 4)}-${d.slice(4)}` : d;
};

/** The riders of this family as a list: a circle with initials, the name, the age and level, and what the club thinks of them. */
export function RidersList({ q, onOpen }: { q: Query<{ riders: Mine[] }>; onOpen: (r: Mine) => void }) {
  const list = q.data?.riders ?? [];
  if (!list.length) return <Text style={{ padding: 16, color: color.muted }}>{q.loading ? tr('Looking…') : tr('No riders on your account yet.')}</Text>;
  return <>{list.map((r, i) => {
    const age = ageOf(r.dateOfBirth);
    return (
      <Pressable key={r.id} accessibilityRole="button" onPress={() => onOpen(r)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, backgroundColor: pressed ? color.alt : 'transparent' })}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: color.alt, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontFamily: font.semi, color: color.accent }}>{initials(r.fullName)}</Text></View>
        <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 68, borderBottomWidth: i === list.length - 1 ? 0 : 1, borderBottomColor: color.line }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontFamily: font.semi, fontSize: 16 }} numberOfLines={1}>{r.fullName}</Text>
            <Text style={{ color: waiting(r) ? color.warnFg : color.muted, fontSize: 13.5 }} numberOfLines={1}>{[age !== null ? `${age} ${tr('years')}` : null, cap(r.level), waiting(r) ? statusText(r) : null].filter(Boolean).join(' · ')}</Text>
          </View>
          <Icon d={ICON.right} size={18} tint={color.muted} />
        </View>
      </Pressable>
    );
  })}</>;
}

/** One rider in a popup: the facts the club holds, as plain rows. */
export function RiderInfo({ rider, onClose }: { rider: Mine; onClose: () => void }) {
  const age = ageOf(rider.dateOfBirth);
  const rows: [string, string][] = [
    [tr('Age'), age !== null ? `${age} ${tr('years')}` : '—'],
    [tr('Date of birth'), rider.dateOfBirth ?? '—'],
    [tr('Level'), cap(rider.level) || '—'],
    [tr('Weight'), rider.weightKg ? `${rider.weightKg} kg` : '—'],
    [tr('Status'), statusText(rider)],
  ];
  return (
    <Popup onClose={onClose}>
      <View style={{ alignItems: 'center', gap: 8 }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: color.accentInk, fontFamily: font.displayBold, fontSize: 26 }}>{initials(rider.fullName)}</Text></View>
        <Text style={{ fontFamily: font.displayBold, fontSize: 24, letterSpacing: -0.6, textAlign: 'center' }}>{rider.fullName}</Text>
      </View>
      {waiting(rider) && <Text style={{ color: color.warnFg, backgroundColor: color.warnBg, padding: 14, borderRadius: 18, fontSize: 14, lineHeight: 20 }}>{tr('The club is checking this rider. Booking opens once it is approved.')}</Text>}
      <View style={{ paddingHorizontal: 4 }}>
        {rows.map(([n, v], i) => (
          <View key={n} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 13, borderBottomWidth: i === rows.length - 1 ? 0 : 1, borderBottomColor: color.line }}>
            <Text style={{ color: color.muted, fontSize: 15 }}>{n}</Text>
            <Text style={{ flex: 1, textAlign: 'right', fontSize: 15 }}>{v}</Text>
          </View>
        ))}
      </View>
      <Btn title={tr('Close')} onPress={onClose} />
    </Popup>
  );
}

/** Add a child: name and date of birth are needed; the rest helps the coaches. The club approves the rider before booking opens. */
export function AddChild({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [weight, setWeight] = useState('');
  const [medical, setMedical] = useState('');
  const [allergies, setAllergies] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  const ready = name.trim().length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(dob);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const w = parseInt(weight, 10);
      await post('/riders', { fullName: name.trim(), dateOfBirth: dob, relation: 'ward', ...(Number.isFinite(w) ? { weightKg: w } : {}), ...(medical.trim() ? { medicalNotes: medical.trim() } : {}), ...(allergies.trim() ? { allergies: allergies.trim() } : {}) });
      setAdded(true);
    } catch (e) { setError(errorText(e)); }
    setBusy(false);
  };
  if (added) return <Success title={tr('Child added')} sub={tr('The club will check the details and approve the rider. You can book once it is approved.')} onDone={onDone}><ResultRow ok title={name.trim()} note={dob} /></Success>;
  return (
    <Sheet title={tr('Add a child')} onClose={onClose}>
      <Field label={`${tr('Full name')} *`} value={name} onChangeText={setName} autoCapitalize="words" returnKeyType="next" />
      <Field label={`${tr('Date of birth')} *`} hint={tr('Year, month, day: for example 2016-05-30')} value={dob} onChangeText={(t) => setDob(dateInput(t))} keyboardType="number-pad" placeholder="YYYY-MM-DD" maxLength={10} />
      <Field label={tr('Weight (kg)')} value={weight} onChangeText={(t) => setWeight(t.replace(/\D/g, '').slice(0, 3))} keyboardType="number-pad" />
      <Field label={tr('Medical notes')} value={medical} onChangeText={setMedical} multiline />
      <Field label={tr('Allergies')} value={allergies} onChangeText={setAllergies} multiline />
      <ErrorText>{error}</ErrorText>
      <Btn kind="primary" disabled={!ready || busy} title={busy ? tr('One moment…') : tr('Add child')} onPress={() => void save()} />
      <Btn title={tr('Cancel')} onPress={onClose} />
    </Sheet>
  );
}
