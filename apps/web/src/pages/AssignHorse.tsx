import { Select } from '../ui/Select';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { post } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { MANAGER_ROLES } from '../constants';
import type { Role } from '../constants';
import { tr } from '../i18n';
import type { RosterBooking } from '../lib/types';
import { errorText, useQuery } from '../lib/useApi';
import { Btn, Load, Modal, useToast } from '../ui/kit';

interface Suggest { suitable: { id: string; name: string }[]; unsuitable: { id: string; name: string; problems: { code: string; message: string }[] }[] }
/** Limits a manager may knowingly go past. Everything else can never be overridden, so those horses are not offered. */
const WORKLOAD = ['HORSE_REST_GAP', 'HORSE_DAILY_LIMIT', 'HORSE_WEEKLY_LIMIT'];

/** Only horses that can really take this session are listed; the others are named with the reason, so nothing is a surprise. */
export function AssignHorse({ occurrenceId, riders, onClose, onDone }: { occurrenceId: string; riders: RosterBooking[]; onClose: () => void; onDone: () => void }) {
  const { user } = useAuth();
  const manager = MANAGER_ROLES.includes(user!.role as Role);
  const [riderId, setRider] = useState('');
  const [horseId, setHorse] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = useQuery<Suggest>(`/schedule/${occurrenceId}/horses/suggestions${riderId ? `?riderId=${riderId}` : ''}`);
  const free = q.data?.suitable ?? [];
  const overLimit = manager && reason.trim() ? (q.data?.unsuitable ?? []).filter((h) => h.problems.every((p) => WORKLOAD.includes(p.code))) : [];
  const options = [...free.map((h) => ({ ...h, note: '' })), ...overLimit.map((h) => ({ id: h.id, name: h.name, note: ` (${tr('over its limit')})` }))];
  const chosen = options.some((h) => h.id === horseId) ? horseId : '';

  const toast = useToast();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post(`/schedule/${occurrenceId}/horses`, { horseId: chosen, ...(riderId ? { riderId } : {}), ...(reason.trim() ? { override: { reason: reason.trim() } } : {}) });
      toast(tr('Horse assigned'));
      onDone();
    } catch (err) { setError(errorText(err)); setBusy(false); }
  }

  return (
    <Modal title="Assign a horse" onClose={onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="ah-rider">{tr('For which rider (optional)')}</label>
          <Select id="ah-rider" value={riderId} onChange={(e) => setRider(e.target.value)}>
            <option value="">{tr('Everyone')}</option>
            {riders.map((r) => <option key={r.riderId} value={r.riderId}>{r.riderName}</option>)}
          </Select>
        </div>
        <Load q={q}>{(d) => (
          <>
            <div className="field">
              <label htmlFor="ah-horse">{tr('Horse')} *</label>
              <Select id="ah-horse" value={chosen} disabled={!options.length} onChange={(e) => setHorse(e.target.value)}>
                <option value="">{tr(options.length ? 'Choose…' : 'No horse is free for this time')}</option>
                {options.map((h) => <option key={h.id} value={h.id}>{h.name}{h.note}</option>)}
              </Select>
              <span className="hint">{tr('Only horses that are free and fit for this session are listed.')}</span>
            </div>
            {d.unsuitable.length > 0 && (
              <details className="note">
                <summary>{d.unsuitable.length} {tr('not available. See why')}</summary>
                {d.unsuitable.map((h) => <div key={h.id}><b>{h.name}</b>: {h.problems.map((p) => p.message).join(' ')}</div>)}
              </details>
            )}
          </>
        )}</Load>
        {manager && (
          <div className="field">
            <label htmlFor="ah-reason">{tr('Override reason')}</label>
            <input id="ah-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
            <span className="hint">{tr('Only to knowingly break a rest or workload limit. Safety rules can never be overridden.')}</span>
          </div>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="form-actions"><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" type="submit" disabled={busy || !chosen}>Assign</Btn></div>
      </form>
    </Modal>
  );
}
