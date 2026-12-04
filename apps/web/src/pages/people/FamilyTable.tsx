import { tr } from '../../i18n';
import { label } from '../../lib/format';
import type { DirectoryRider, Family } from '../../lib/types';
import { Avatar, Badge, Table } from '../../ui/kit';

/** A line of the list: a parent's heading (with their own rider record only if they ride), or a rider. */
interface Line { key: string; name: string; type: string; contact: string[]; login: boolean | null; rider: DirectoryRider | null; child: boolean; open: string; parentKey: string | null }

const contact = (phone: string | null, email: string | null) => [phone, email].filter((x): x is string => !!x);

function lines(families: Family[], flat: boolean): Line[] {
  return families.flatMap((f) => {
    const own = f.riders.find((r) => r.isParent) ?? null;
    const children = f.riders.filter((r) => r !== own);
    const out: Line[] = [];
    const p = f.parent;
    if (p && !flat) {
      out.push({
        key: `parent-${f.key}`, name: p.name, type: `${tr('Parent')}, ${p.wards} ${tr(p.wards === 1 ? 'child' : 'children')}${own ? `, ${tr('also rides')}` : ''}`,
        contact: contact(p.phone, p.email), login: p.loginAllowed, rider: own, child: false, open: own?.id ?? children[0]!.id, parentKey: own ? null : f.key,
      });
    }
    for (const r of p && !flat ? children : f.riders) {
      const under = !!p && !flat;
      const adult = r.years >= 18;
      out.push({
        key: r.id, name: r.fullName, type: `${tr(r.isParent ? 'Parent' : adult ? 'Adult rider' : 'Child')}, ${r.years}`,
        contact: under ? [] : r.isParent && p ? contact(p.phone, p.email) : !adult && p ? contact(p.phone, p.email) : contact(r.phone, r.email),
        login: under || (!adult && p) ? null : r.isParent && p ? p.loginAllowed : r.login, rider: r, child: under, open: r.id, parentKey: null,
      });
    }
    return out;
  });
}

/** Riders listed under their parent. "flat" leaves the parent headings out, for the adults on their own. */
export function FamilyTable({ families, flat, onOpen, onParent }: { families: Family[]; flat: boolean; onOpen: (riderId: string) => void; onParent: (riderId: string, familyKey: string) => void }) {
  return (
    <Table rowKey={(l) => l.key} rows={lines(families, flat)} empty="No riders found." onRow={(l) => (l.parentKey ? onParent(l.open, l.parentKey) : onOpen(l.open))} cols={[
      { head: 'Name', width: '2.2fr', cell: (l) => <span className={`who${l.child ? ' under' : ''}`}><Avatar name={l.name} /><b>{l.name}</b></span> },
      { head: 'Type', width: '1.3fr', cell: (l) => <span>{l.type}{l.rider?.isWalkIn && <><br /><span className="sub">{tr('Walk-in')}</span></>}</span> },
      { head: 'Contact', width: '1.6fr', cell: (l) => (l.child ? <span className="sub">{tr('Parent’s')}</span> : <span>{l.contact[0] ?? '—'}{l.contact[1] && <><br /><span className="sub">{l.contact[1]}</span></>}</span>) },
      { head: 'Login', width: '0.6fr', cell: (l) => (l.login === null ? '' : tr(l.login ? 'Yes' : 'No')) },
      { head: 'DOB', width: '1.1fr', cell: (l) => (l.rider ? <span className="nowrap">{l.rider.dateOfBirth}</span> : '') },
      { head: 'Skill Level', width: '1.1fr', cell: (l) => (l.rider ? label(l.rider.level) : '') },
      { head: 'Status', cell: (l) => (l.rider ? <Badge value={l.rider.status} /> : '') },
    ]} />
  );
}
