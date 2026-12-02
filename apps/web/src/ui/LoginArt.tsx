import { tr } from '../i18n';
import { Icon } from './Icon';
import { Logo } from './Logo';

const CHECK = 'M5 12.5l4.5 4.5L19 7.5';

/** The indigo panel beside every sign-in form: what the app does, and a small picture of how it looks. */
export function LoginArt() {
  const points = ['Classes, rides and horses are scheduled for you', 'Packages, payments and receipts in one place', 'Parents see and change their own bookings'];
  return (
    <aside className="login-art" aria-hidden="true">
      <Logo size={30} />
      <div className="art-body">
        <h2>{tr('Run the whole club from one place.')}</h2>
        <ul className="art-points">
          {points.map((p) => (
            <li key={p}><span className="art-tick"><Icon d={CHECK} size={14} /></span>{tr(p)}</li>
          ))}
        </ul>
      </div>
      <div className="art-preview">
        <div className="art-card">
          <span className="art-card-h">{tr('Today')}</span>
          <div className="art-row"><b>09:00</b><span>{tr('Beginner group')}</span><i className="art-pill">{tr('Full')}</i></div>
          <div className="art-row"><b>10:30</b><span>{tr('Private lesson')}</span><i className="art-pill ok">1 {tr('free')}</i></div>
          <div className="art-row"><b>12:45</b><span>{tr('Trial Ride')}</span><i className="art-pill ok">3 {tr('free')}</i></div>
        </div>
        <div className="art-tile coral"><span>{tr('Classes left')}</span><b>7</b></div>
        <div className="art-tile sand"><span>{tr('Next lesson')}</span><b>09:45</b></div>
      </div>
    </aside>
  );
}
