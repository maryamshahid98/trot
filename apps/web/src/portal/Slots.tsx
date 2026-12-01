import { useState } from 'react';
import { Link } from 'react-router-dom';
import { tr } from '../i18n';
import { useBranch } from '../lib/branch';
import { addDays, dayEndIso, dayStartIso, fmtDay, fmtTime, label, money, places, todayLocal } from '../lib/format';
import { qs, useQuery } from '../lib/useApi';
import type { Occurrence } from '../lib/types';
import { BookDialog } from '../pages/RepeatBooking';
import { Btn, Card, Load, Modal, PageHead, Table } from '../ui/kit';
import type { FamilyRider } from './types';

const DAYS = 28;

/** The classes and rides a family can book, four weeks at a time, with the places left. */
export function Slots() {
  const { branchId, currency } = useBranch();
  const [from, setFrom] = useState(todayLocal());
  const [openedAt] = useState(() => Date.now());
  const [picked, setPicked] = useState<Occurrence | null>(null);
  const [rider, setRider] = useState<FamilyRider | null>(null);
  const q = useQuery<Occurrence[]>(branchId ? `/schedule${qs({ branchId, from: dayStartIso(from), to: dayEndIso(addDays(from, DAYS - 1)) })}` : null);
  const riders = useQuery<{ riders: FamilyRider[] }>('/riders/mine');
  const free = (o: Occurrence) => Math.max(0, (o.places ?? o.capacity) - o.booked);
  const close = () => { setPicked(null); setRider(null); };

  return (
    <>
      <PageHead title="Book a slot" sub={`${fmtDay(dayStartIso(from))} – ${fmtDay(dayStartIso(addDays(from, DAYS - 1)))}`} actions={
        <>
          <Btn disabled={from <= todayLocal()} onClick={() => setFrom(addDays(from, -DAYS) < todayLocal() ? todayLocal() : addDays(from, -DAYS))}>‹ Earlier</Btn>
          <input className="chip" type="date" aria-label={tr('From')} min={todayLocal()} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          <Btn onClick={() => setFrom(addDays(from, DAYS))}>Later ›</Btn>
        </>
      } />
      <div className="page">
        {riders.data && !riders.data.riders.length && (
          <div className="note"><b>{tr('Step 1: add who is riding.')}</b> {tr('Then send their documents and book.')} <Link to="/my-riders">{tr('Add a rider')}</Link></div>
        )}
        {riders.data?.riders.some((r) => r.status === 'pending_review') && (
          <div className="note">{tr('A rider is waiting for the club’s approval. Send the medical form and accept the waiver, then you can book and the place is held for you.')} <Link to="/my-riders">{tr('My riders')}</Link></div>
        )}
        <Card title="Choose a class or ride" flex>
          <Load q={q}>{(list) => (
            <Table rowKey={(o) => o.id} empty="Nothing is open for booking in these weeks. Press Later to look further ahead, or contact the club."
              rows={list.filter((o) => Date.parse(o.startsAt) > openedAt).sort((a, b) => a.startsAt.localeCompare(b.startsAt))}
              cols={[
                { head: 'Day', cell: (o) => fmtDay(o.startsAt) }, { head: 'Time', cell: (o) => `${fmtTime(o.startsAt)}–${fmtTime(o.endsAt)}` },
                { head: 'Class or ride', cell: (o) => <b>{o.title}</b>, width: '1.5fr' }, { head: 'Where', cell: (o) => o.arenaName },
                { head: 'Level', cell: (o) => label(o.minLevel) }, { head: 'Price', cell: (o) => money(o.priceMinor, currency) },
                { head: 'Places left', cell: (o) => (free(o) ? places(free(o)) : <span className="sub">{tr('Full')}</span>) },
                // Nothing to press until there is a rider to book.
                { head: '', right: true, cell: (o) => (riders.data?.riders.length ? <Btn small kind="primary" onClick={() => setPicked(o)}>{free(o) ? 'Book' : 'Join waitlist'}</Btn> : null) },
              ]} />
          )}</Load>
        </Card>
      </div>
      {picked && !rider && (
        <Modal title="Who is riding?" onClose={close}>
          <Load q={riders}>{(d) => (
            <Table rowKey={(r) => r.id} rows={d.riders} empty="Add a rider first, under My riders." onRow={setRider}
              cols={[{ head: 'Rider', cell: (r) => <b>{r.fullName}</b> }, { head: 'Level', cell: (r) => label(r.level) }]} />
          )}</Load>
        </Modal>
      )}
      {picked && rider && <BookDialog occ={picked} rider={rider} onClose={close} onDone={() => { close(); q.reload(); }} />}
    </>
  );
}
