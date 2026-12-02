import type { ReactNode } from 'react';
import { tr } from '../i18n';
import { POLICY_TEXT } from '../i18n/policy';
import { label, money } from '../lib/format';
import { Btn } from '../ui/kit';

type Rules = Record<string, unknown>;

/** How each rule reads: the unit after a number, and which section of the page it belongs to. */
const UNIT: Record<string, string> = {
  freeCancelHoursBefore: 'hours', officeHoldMinutes: 'minutes', maxUnpaidSessions: 'dates', waitlistOfferMinutes: 'minutes',
  guardianRequiredUnderAge: 'years', horseMinRestBetweenMinutes: 'minutes',
};
const SECTIONS: { title: string; sub: string; keys: string[] }[] = [
  { title: 'Cancelling and paying', sub: 'When a rider may cancel, and how long an unpaid place is held.', keys: ['freeCancelHoursBefore', 'officeHoldMinutes', 'maxUnpaidSessions', 'lateCancelConsumesClass', 'noShowConsumesClass'] },
  { title: 'Waiting list and bookings', sub: 'How places are offered and how many a rider may take.', keys: ['waitlistOfferMinutes', 'maxBookingsPerRiderPerDay'] },
  { title: 'Riders and papers', sub: 'Who needs a guardian, and what must be signed before riding.', keys: ['guardianRequiredUnderAge', 'requireMedicalForm', 'requireWaiver'] },
  { title: 'Horse welfare', sub: 'How hard a horse may work, and who picks it.', keys: ['horseMaxSessionsPerDay', 'horseMaxSessionsPerWeek', 'horseMinRestBetweenMinutes', 'horseSelection'] },
  { title: 'Money and approvals', sub: 'What the desk may do without a manager or owner.', keys: ['adjustmentManagerThresholdMinor', 'allowManagerUnpaidConfirmation'] },
];

function value(k: string, v: unknown, currency: string): ReactNode {
  if (typeof v === 'boolean') return <span className={`badge ${v ? 'good' : 'neutral'}`}>{tr(v ? 'Yes' : 'No')}</span>;
  if (k === 'horseSelection') return <span className="rule-v">{label(String(v))}</span>;
  if (k.endsWith('Minor')) return <span className="rule-v">{money(Number(v), currency)}</span>;
  const unit = UNIT[k];
  return <span className="rule-v">{String(v ?? '—')}{unit ? <small> {tr(unit)}</small> : null}</span>;
}

/** The booking rules, grouped by what they decide, each as a plain sentence with its value at the end. */
export function RulesView({ policy, currency, canEdit, onEdit }: { policy: Rules; currency: string; canEdit: boolean; onEdit: () => void }) {
  const cancel = Number(policy.freeCancelHoursBefore ?? 0);
  const papers = policy.requireMedicalForm === true || policy.requireWaiver === true;
  return (
    <>
      <div className="row">
        <div className="stat indigo"><span className="stat-l">{tr('Free cancellation')}</span><span className="stat-v">{cancel} {tr('hours')}</span><span className="stat-s">{tr('before the class starts')}</span></div>
        <div className="stat coral"><span className="stat-l">{tr('A horse works at most')}</span><span className="stat-v">{String(policy.horseMaxSessionsPerDay ?? '—')} {tr('a day')}</span><span className="stat-s">{String(policy.horseMaxSessionsPerWeek ?? '—')} {tr('a week')}</span></div>
        <div className="stat"><span className="stat-l">{tr('Papers needed to ride')}</span><span className="stat-v">{tr(papers ? 'Yes' : 'No')}</span><span className="stat-s">{tr(papers ? 'Medical form or waiver' : 'Medical form and waiver are not required')}</span></div>
      </div>
      <div className="rules">
        {SECTIONS.map((s) => (
          <section key={s.title} className="card rule-card">
            <div className="card-head">
              <div><h2 className="card-title">{tr(s.title)}</h2><span className="sub">{tr(s.sub)}</span></div>
              {canEdit && <Btn small onClick={onEdit}>Edit</Btn>}
            </div>
            <ul className="rule-list">
              {s.keys.filter((k) => POLICY_TEXT[k]).map((k) => (
                <li key={k}>
                  <span className="rule-t"><b>{tr(POLICY_TEXT[k]!.label.replace(/ \((hours|minutes)[^)]*\)$/, ''))}</b>{POLICY_TEXT[k]!.hint ? <span className="sub">{tr(POLICY_TEXT[k]!.hint)}</span> : null}</span>
                  {value(k, policy[k], currency)}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
