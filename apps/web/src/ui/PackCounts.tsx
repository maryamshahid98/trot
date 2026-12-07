import { tr } from '../i18n';

/** What a package has done: rides not booked yet, rides booked and still to come, rides already used. */
export function PackCounts({ left, booked, used }: { left: number; booked: number; used: number }) {
  return (
    <div className="pack-counts">
      {([['Unbooked', left], ['Booked', booked], ['Used', used]] as const).map(([name, n]) => (
        <div className="pack-balance" key={name}><b>{n}</b><span className="sub">{tr(name)}</span></div>
      ))}
    </div>
  );
}
