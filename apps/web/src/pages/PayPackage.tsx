import { post } from '../api/client';
import { OFFICE_METHODS } from '../constants';
import { fromMinor, money, toMinor } from '../lib/format';
import { FormDialog } from '../ui/FormDialog';
import { opts } from '../ui/pickers';

/** The next installment of a package. The amount starts at everything still owed. */
export function PayPackage({ pkg, currency, onClose, onDone }: { pkg: { id: string; name: string; dueMinor: number }; currency: string; onClose: () => void; onDone: () => void }) {
  return (
    <FormDialog done="Payment recorded" title={`Take payment: ${pkg.name}`} submit="Take payment" onClose={onClose} onDone={onDone}
      initial={{ amount: fromMinor(pkg.dueMinor), method: OFFICE_METHODS[0] }}
      fields={[
        { name: 'amount', label: 'Amount (AED)', type: 'money', required: true, hint: `Balance due: ${money(pkg.dueMinor, currency)}. Rides unlock as they are paid for.` },
        { name: 'method', label: 'Method', type: 'select', required: true, options: opts(OFFICE_METHODS) },
      ]}
      onSubmit={(v) => post(`/packages/${pkg.id}/payment`, { amountMinor: toMinor(String(v.amount)), method: v.method })} />
  );
}
