import type { Tx } from './core.ts';
import { receiptOfSql, singleRideSql } from '../payments/installments.ts';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { decideCancellation, place, spotsLeft } from '@trot/domain';
import type { AuthUser } from '../auth/decorators.ts';
import { OWNS_RIDER, writeAudit } from '../common/audit.ts';
import { epochMs } from '../common/sql.ts';
import { loadPolicy } from '../common/policy.ts';
import { parse } from '../common/validate.ts';
import {
  AUDIT, BOOKING_SOURCE, BOOKING_STATUS, CANCEL_CAUSE, ENTITY, LIMITS, OCCURRENCE_STATUS, PG_ERROR, PROBLEM, ROLE, WAITLIST_STATUS,
} from '../config/constants.ts';
import { DbService } from '../db/db.service.ts';
import { queueForRider } from '../notifications/outbox.ts';
import { calendarFile } from './calendar.ts';
import { branchFor } from '../common/branch.ts';
import { CalendarQuery, CancelBooking, CreateBooking, IdParam, RegisterQuery, RosterQuery } from './bookings.schemas.ts';
import {
  evaluate, expireStaleHolds, insertBooking, LIVE, lockOccurrence, policyFor, promoteWaitlist, returnPackageClass, toBooking, toOccurrence,
} from './core.ts';
import { AssignmentsService } from '../horses/assignments.service.ts';
import { pgErrorCode } from '../common/errors.ts';
import { limitReason, unpaidRoom } from './unpaid-limit.ts';
import { canWaitForReview, reviewDeadline, tellReviewers } from './review.ts';

const isStaff = (u: AuthUser) => u.role === ROLE.RECEPTION || u.role === ROLE.MANAGER || u.role === ROLE.OWNER;
export const cannotBook = (reasons: unknown[]) => new UnprocessableEntityException({ message: 'This booking cannot be made.', problems: reasons });

@Injectable()
export class BookingsService {
  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(AssignmentsService) private readonly horses: AssignmentsService,
  ) {}

  /** seriesId is set only by the weekly booking, never taken from the request. */
  /** `buy` makes the purchase that pays for this booking, in the same transaction: a refused booking takes no money. */
  async create(body: unknown, user: AuthUser, seriesId?: string, buy?: (c: Tx) => Promise<string>) {
    const b = parse(CreateBooking, body);
    const now = Date.now();
    const customer = user.role === ROLE.CUSTOMER;

    try {
      return await this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
        // A ride in an open slot gets its horse before the rules are read; any refusal below undoes it with the rest.
        await this.horses.reserveFor(c, b.occurrenceId, b.riderId, user);
        const occRow = await lockOccurrence(c, b.occurrenceId);
        // A customer must not learn that an unpublished class exists.
        if (!occRow || (customer && occRow.status !== OCCURRENCE_STATUS.PUBLISHED)) throw new NotFoundException('Class not found.');
        const occ = toOccurrence(occRow) as typeof occRow;
        occ.branchId = occRow.branchId;
        await expireStaleHolds(c, occ.id, occ.branchId, now);
        const policy = await loadPolicy(c, occ.branchId);
        if (buy) b.packageId = await buy(c);

        const ev = await evaluate(c, { occ, riderId: b.riderId, payWith: b.payWith, packageId: b.packageId, now, policy, ownedBy: customer ? user.id : undefined });
        if (ev.kind === 'no_rider') throw new NotFoundException('Rider not found.');
        if (ev.kind === 'wrong_branch') throw cannotBook([{ code: PROBLEM.RIDER_WRONG_BRANCH, message: 'This rider belongs to a different branch.' }]);
        if (customer && b.payAtSession) {
          // One family's requests are counted one after the other, so two quick clicks cannot both take the last unpaid date.
          await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`unpaid:${user.id}`]);
          if ((await unpaidRoom(c, user.id, policy.maxUnpaidSessions)) < 1) ev.reasons.push(limitReason(policy.maxUnpaidSessions));
        }
        // A family whose papers are sent but unchecked may hold the place while staff look. Staff decide at the desk, so not for them.
        const inReview = customer && ev.reasons.length > 0 && (await canWaitForReview(c, b.riderId, ev.reasons));
        if (ev.reasons.length > 0 && !inReview) throw cannotBook(ev.reasons);

        const walkIn = !customer && (await c.query(`SELECT 1 FROM riders WHERE id = $1 AND is_walk_in`, [b.riderId])).rowCount;
        const source = customer ? BOOKING_SOURCE.CUSTOMER_APP : walkIn ? BOOKING_SOURCE.WALK_IN : BOOKING_SOURCE.STAFF_PORTAL;
        let placement: string = place(occ, ev.inClass, b.payWith, now, policy);
        // Places promised to people with an open waitlist offer are not free for newcomers.
        if (placement !== 'waitlisted' && ev.offered >= spotsLeft(occ, ev.inClass, now, policy)) placement = 'waitlisted';

        if (inReview) {
          // The waitlist offers places only to approved riders, so a full session is simply refused.
          if (placement === 'waitlisted') throw cannotBook(ev.reasons);
          placement = BOOKING_STATUS.PENDING_OFFICE_PAYMENT;
        }

        const inSlot = !!(await c.query(`SELECT 1 FROM occurrences WHERE id = $1 AND slot_id IS NOT NULL`, [occ.id])).rowCount;
        // Open slots have no waitlist: a full one is simply refused.
        if (placement === 'waitlisted' && inSlot) throw cannotBook([{ code: 'SLOT_FULL' as typeof PROBLEM.RIDER_WRONG_BRANCH, message: 'This slot is full.' }]);

        if (placement === 'waitlisted') {
          // clock_timestamp(), not the default now(): now() is when this transaction began, which can be earlier than
          // another request that queued on the class lock first. The place in line is the order the lock was won.
          const w = (await c.query(`INSERT INTO waitlist_entries (occurrence_id, rider_id, joined_at, series_id) VALUES ($1,$2,clock_timestamp(),$3) RETURNING id`, [b.occurrenceId, b.riderId, seriesId ?? null])).rows[0];
          const position = (
            await c.query(
              `SELECT count(*)::int AS n FROM waitlist_entries WHERE occurrence_id = $1 AND status = $2 AND (joined_at, id) <= (SELECT joined_at, id FROM waitlist_entries WHERE id = $3)`,
              [b.occurrenceId, WAITLIST_STATUS.ACTIVE, w.id],
            )
          ).rows[0].n;
          await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_WAITLIST, ENTITY.WAITLIST_ENTRY, w.id, { occurrenceId: b.occurrenceId, riderId: b.riderId });
          return { status: 'waitlisted' as const, waitlistEntryId: w.id as string, position: position as number };
        }

        const ins = await insertBooking(c, { branchId: occ.branchId, occurrenceId: occ.id, riderId: b.riderId, status: placement, payWith: b.payWith, packageId: b.packageId, source, userId: user.id, now, policy, seriesId, payUntil: b.payAtSession && !inReview ? occ.endsAt : undefined, reviewUntil: inReview ? reviewDeadline(now, occ.startsAt) : undefined });
        if (inSlot) await this.horses.releaseSpare(c, occ.id);
        if (inReview) {
          // The choice of when to pay is kept for the day the booking is approved.
          if (b.payAtSession) await c.query(`UPDATE bookings SET pay_at_session = true WHERE id = $1`, [ins.id]);
          await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_CREATE, ENTITY.BOOKING, ins.id, { occurrenceId: b.occurrenceId, riderId: b.riderId, payWith: b.payWith, status: 'in_review' });
          await queueForRider(c, b.riderId, { event: 'booking.in_review', branchId: occ.branchId, occurrenceId: occ.id, dedupeKey: `booking:${ins.id}:created`, data: { decideBy: ins.holdExpiresAt } });
          await tellReviewers(c, { branchId: occ.branchId, occurrenceId: occ.id, bookingId: ins.id, riderId: b.riderId, until: ins.holdExpiresAt! });
          const held = (await c.query(`SELECT number FROM bookings WHERE id = $1`, [ins.id])).rows[0].number as string;
          return { id: ins.id, number: held, status: 'in_review' as string, holdExpiresAt: ins.holdExpiresAt };
        }
        await writeAudit(c, user, occ.branchId, AUDIT.BOOKING_CREATE, ENTITY.BOOKING, ins.id, { occurrenceId: b.occurrenceId, riderId: b.riderId, payWith: b.payWith, status: placement });
        await queueForRider(c, b.riderId, {
          event: placement === BOOKING_STATUS.PENDING_OFFICE_PAYMENT ? 'booking.pending_payment' : 'booking.confirmed', branchId: occ.branchId, occurrenceId: occ.id,
          dedupeKey: `booking:${ins.id}:created`, data: { amountMinor: occ.priceMinor, holdMinutes: policy.officeHoldMinutes, payAtSession: b.payAtSession },
        });
        const number = (await c.query(`SELECT number FROM bookings WHERE id = $1`, [ins.id])).rows[0].number as string;
        return { id: ins.id, number, status: placement, holdExpiresAt: ins.holdExpiresAt };
      });
    } catch (e: unknown) {
      if (pgErrorCode(e) === PG_ERROR.CHECK_VIOLATION) throw cannotBook([{ code: PROBLEM.NO_PACKAGE_BALANCE, message: 'No classes left in the package.' }]);
      if (pgErrorCode(e) === PG_ERROR.UNIQUE_VIOLATION) throw new ConflictException('This rider already has a booking or a waitlist place for this class.');
      if (pgErrorCode(e) === PG_ERROR.INSUFFICIENT_PRIVILEGE) throw new ForbiddenException('That is outside the branches you may work in.');
      throw e;
    }
  }

  async cancel(rawId: string, body: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { cause = CANCEL_CAUSE.CUSTOMER } = parse(CancelBooking, body);
    const customer = user.role === ROLE.CUSTOMER;
    // Only staff can say the club or the weather caused it. A customer cannot waive their own late fee that way.
    if (customer && cause !== CANCEL_CAUSE.CUSTOMER) throw new ForbiddenException('Only staff can cancel because of the club or the weather.');
    const now = Date.now();

    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      // Lock the class first, then the booking, in the same order everywhere, so two actions never wait on each other.
      const pre = (
        await c.query(`SELECT b.occurrence_id AS "occurrenceId" FROM bookings b JOIN riders r ON r.id = b.rider_id WHERE b.id = $1 AND ($2::boolean = false OR ${OWNS_RIDER('r', '$3')})`, [id, customer, user.id])
      ).rows[0];
      if (!pre) throw new NotFoundException('Booking not found.');
      const occRow = (await lockOccurrence(c, pre.occurrenceId))!;
      const row = (
        await c.query(
          `SELECT b.id, b.in_review AS "inReview", b.branch_id AS "branchId", b.occurrence_id AS "occurrenceId", b.rider_id AS "riderId", b.status, b.pay_with AS "payWith",
                  b.rider_package_id AS "packageId", ${epochMs('b.created_at')} AS "createdAt", ${epochMs('b.hold_expires_at')} AS "holdExpiresAt"
             FROM bookings b WHERE b.id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0];

      const policy = await loadPolicy(c, occRow.branchId);
      const decision = decideCancellation(toBooking(row), toOccurrence(occRow), now, cause, policyFor(policy, occRow));
      if (!decision.allowed) throw new ConflictException({ message: decision.reason, problems: [{ code: PROBLEM.CANNOT_CANCEL, message: decision.reason }] });
      if (row.inReview) Object.assign(decision, { consumesClass: false, returnsPackageClass: false, reason: 'Cancelled before approval.' });
      await c.query(`UPDATE bookings SET status = $2, in_review = false, cancelled_at = now(), cancel_cause = $3, consumed_class = $4 WHERE id = $1`, [id, BOOKING_STATUS.CANCELLED, cause, decision.consumesClass]);
      if (decision.returnsPackageClass && row.packageId) await returnPackageClass(c, row.packageId, id, user.id);
      await queueForRider(c, row.riderId, { event: 'booking.cancelled', branchId: row.branchId, occurrenceId: row.occurrenceId, dedupeKey: `booking:${id}:cancelled`, data: { byClub: cause === CANCEL_CAUSE.CLUB } });
      await writeAudit(c, user, row.branchId, AUDIT.BOOKING_CANCEL, ENTITY.BOOKING, id, { cause, consumedClass: decision.consumesClass, returnedToPackage: decision.returnsPackageClass });

      // The freed place goes to the next person waiting.
      const offers = await promoteWaitlist(c, { ...toOccurrence(occRow), branchId: occRow.branchId }, now, policy, user);
      return { id, status: BOOKING_STATUS.CANCELLED, consumedClass: decision.consumesClass, returnedToPackage: decision.returnsPackageClass, reason: decision.reason, waitlistOffers: offers.length };
    });
  }

  /** What cancelling would do, shown to staff before they confirm (BRD 5.7). Changes nothing. */
  async cancelPreview(rawId: string, query: unknown, user: AuthUser) {
    const { id } = parse(IdParam, { id: rawId });
    const { cause = CANCEL_CAUSE.CUSTOMER } = parse(CancelBooking, query);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const row = (
        await c.query(
          `SELECT b.id, b.occurrence_id AS "occurrenceId", b.rider_id AS "riderId", b.status, b.pay_with AS "payWith", b.rider_package_id AS "packageId", ${epochMs('b.created_at')} AS "createdAt", ${epochMs('b.hold_expires_at')} AS "holdExpiresAt" FROM bookings b WHERE b.id = $1`,
          [id],
        )
      ).rows[0];
      if (!row) throw new NotFoundException('Booking not found.');
      const occRow = (await lockOccurrence(c, row.occurrenceId))!;
      const decision = decideCancellation(toBooking(row), toOccurrence(occRow), Date.now(), cause, policyFor(await loadPolicy(c, occRow.branchId), occRow));
      const paid = (
        await c.query(
          `SELECT r.id AS "receiptId", r.number, r.amount_minor AS "paidMinor",
                  coalesce((SELECT sum(f.amount_minor) FROM financial_adjustments f WHERE f.receipt_id = r.id AND f.kind IN ('refund','credit')), 0)::int AS "returnedMinor"
             FROM bookings b JOIN receipts r ON ${receiptOfSql('r', 'b')} WHERE b.id = $1 ORDER BY r.issued_at DESC LIMIT 1`,
          [id],
        )
      ).rows[0];
      const singleRide = !!row.packageId && (await c.query(`SELECT ${singleRideSql('$1')} AS yes`, [row.packageId])).rows[0].yes === true;
      return { cause, ...decision, singleRide, payment: paid ?? null };
    });
  }

  async mine(user: AuthUser) {
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const bookings = (
        await c.query(
          `SELECT b.id, b.status, b.pay_with AS "payWith", b.hold_expires_at AS "holdExpiresAt", b.rider_id AS "riderId", r.full_name AS "riderName",
                  o.id AS "occurrenceId", o.title, o.format, lower(o.during) AS "startsAt", upper(o.during) AS "endsAt",
                  b.number, b.in_review AS "inReview", b.review_note AS "reviewNote", b.series_id AS "seriesId", b.pay_at_session AS "payAtSession", o.price_minor AS "priceMinor",
                  (SELECT x.number FROM receipts x WHERE x.for_booking_id = b.id ORDER BY x.issued_at DESC LIMIT 1) AS "receiptNumber",
                  b.attendance, o.slot_id AS "slotId", o.ride_type_id AS "rideTypeId",
                  coalesce((SELECT rp.number FROM rider_packages rp WHERE rp.id = b.rider_package_id), b.ride_number) AS "packageNumber",
                  EXISTS (SELECT 1 FROM rider_packages rp JOIN package_types pt ON pt.id = rp.package_type_id WHERE rp.id = b.rider_package_id AND pt.single_ride_type_id IS NOT NULL) AS "singleRide",
                  (SELECT a.name FROM arenas a WHERE a.id = o.arena_id) AS "arenaName",
                  coalesce((SELECT t.name FROM ride_types t WHERE t.id = o.ride_type_id), o.title) AS "rideType"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id
            WHERE ${OWNS_RIDER('r', '$1')}
            ORDER BY lower(o.during) DESC LIMIT $2`,
          [user.id, LIMITS.bookingsListLimit],
        )
      ).rows;
      const waitlist = (
        await c.query(
          `SELECT w.id, w.status, w.joined_at AS "joinedAt", w.offer_expires_at AS "offerExpiresAt", w.rider_id AS "riderId", r.full_name AS "riderName",
                  o.id AS "occurrenceId", o.title, lower(o.during) AS "startsAt"
             FROM waitlist_entries w JOIN riders r ON r.id = w.rider_id JOIN occurrences o ON o.id = w.occurrence_id
            WHERE w.status = ANY($2) AND (w.status <> $4 OR w.offer_expires_at > now()) AND ${OWNS_RIDER('r', '$1')}
            ORDER BY lower(o.during) LIMIT $3`,
          [user.id, [WAITLIST_STATUS.ACTIVE, WAITLIST_STATUS.OFFERED], LIMITS.bookingsListLimit, WAITLIST_STATUS.OFFERED],
        )
      ).rows;
      return { bookings, waitlist };
    });
  }

  /** A calendar file of a family's upcoming bookings, or of the ones named. */
  async calendar(query: unknown, user: AuthUser): Promise<string> {
    const { bookingIds } = parse(CalendarQuery, query);
    const customer = user.role === ROLE.CUSTOMER;
    if (!customer && !bookingIds) throw new BadRequestException({ message: 'Name the bookings.', problems: [{ field: 'bookingIds', message: 'is required' }] });
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT b.id, b.number, b.status, r.full_name AS "riderName", o.title, a.name AS place, lower(o.during) AS "startsAt", upper(o.during) AS "endsAt"
             FROM bookings b JOIN riders r ON r.id = b.rider_id JOIN occurrences o ON o.id = b.occurrence_id JOIN arenas a ON a.id = o.arena_id
            WHERE (b.status IN ('confirmed','checked_in') OR (b.status = 'pending_office_payment' AND b.hold_expires_at > now()))
              AND o.status <> 'cancelled' AND upper(o.during) > now()
              AND ($1::boolean = false OR ${OWNS_RIDER('r', '$2')}) AND ($3::uuid[] IS NULL OR b.id = ANY($3))
            ORDER BY lower(o.during) LIMIT $4`,
          [customer, user.id, bookingIds ?? null, LIMITS.bookingsListLimit],
        )
      ).rows;
      if (!rows.length) throw new NotFoundException('There is no upcoming booking to add.');
      return calendarFile(rows.map((r) => ({ ...r, pending: r.status === BOOKING_STATUS.PENDING_OFFICE_PAYMENT })));
    });
  }

  /** Every booking of a branch, one row each, in the club's columns. A lapsed office hold is left out, as on a roster. */
  async register(query: unknown, user: AuthUser) {
    const q = parse(RegisterQuery, query);
    const branchId = branchFor(q.branchId, user);
    const like = q.q ? `%${q.q.replace(/[\\\\%_]/g, (m) => `\\${m}`)}%` : null;
    const digits = (q.q ?? '').replace(/[ ()+-]/g, '').replace(/^0+/, '');
    return this.db.scoped({ branchIds: [branchId], role: user.role }, async (c) => {
      const rows = (
        await c.query(
          `SELECT b.id, b.number, b.status, b.attendance, b.pay_with AS "payWith", b.in_review AS "inReview", r.id AS "riderId", r.full_name AS "riderName",
                  coalesce(r.phone, own.phone, parent.phone) AS mobile, parent.full_name AS "parentName", coalesce(rp.number, b.ride_number) AS "packageNumber",
                  EXISTS (SELECT 1 FROM package_types pt WHERE pt.id = rp.package_type_id AND pt.single_ride_type_id IS NOT NULL) AS "singleRide",
                  o.id AS "occurrenceId", lower(o.during) AS "startsAt", upper(o.during) AS "endsAt", coalesce(t.name, o.title) AS "rideType", a.name AS "arenaName",
                  count(*) OVER()::int AS total
             FROM bookings b
             JOIN riders r ON r.id = b.rider_id
             JOIN occurrences o ON o.id = b.occurrence_id
             LEFT JOIN arenas a ON a.id = o.arena_id
             LEFT JOIN ride_types t ON t.id = o.ride_type_id
             LEFT JOIN rider_packages rp ON rp.id = b.rider_package_id
             LEFT JOIN accounts own ON own.id = r.account_id
             LEFT JOIN LATERAL (SELECT p.full_name, p.phone FROM guardian_riders g JOIN accounts p ON p.id = g.guardian_account_id WHERE g.rider_id = r.id ORDER BY g.is_primary DESC, p.full_name LIMIT 1) parent ON true
            WHERE b.branch_id = $1 AND (b.status <> $2 OR b.hold_expires_at > now())
              AND ($3::timestamptz IS NULL OR lower(o.during) >= $3) AND ($4::timestamptz IS NULL OR lower(o.during) < $4)
              AND ($5::text IS NULL OR unaccent(r.full_name) ILIKE unaccent($5) ESCAPE '\\' OR unaccent(coalesce(parent.full_name, '')) ILIKE unaccent($5) ESCAPE '\\'
                   OR b.number ILIKE $5 ESCAPE '\\' OR coalesce(rp.number, b.ride_number, '') ILIKE $5 ESCAPE '\\'
                   OR ($6::text IS NOT NULL AND (regexp_replace(coalesce(r.phone, own.phone, ''), '\\D', '', 'g') LIKE $6 OR regexp_replace(coalesce(parent.phone, ''), '\\D', '', 'g') LIKE $6)))
              AND ($9::uuid IS NULL OR b.rider_id = $9)
            ORDER BY lower(o.during) ${q.order === 'desc' ? 'DESC' : 'ASC'}, b.number
            LIMIT $7 OFFSET $8`,
          [branchId, BOOKING_STATUS.PENDING_OFFICE_PAYMENT, q.from ?? null, q.to ?? null, like, /^\d{3,}$/.test(digits) ? `%${digits}%` : null, q.limit, q.offset, q.riderId ?? null],
        )
      ).rows;
      return { total: (rows[0]?.total ?? 0) as number, bookings: rows.map(({ total: _total, ...row }) => row) };
    });
  }

  async roster(query: unknown, user: AuthUser) {
    const { occurrenceId } = parse(RosterQuery, query);
    return this.db.scoped({ branchIds: user.branchIds, role: user.role }, async (c) => {
      const occ = (await c.query(`SELECT id, coach_id AS "coachId", title, capacity FROM occurrences WHERE id = $1`, [occurrenceId])).rows[0];
      // A coach sees only their own classes. Staff see every class in their branches.
      if (!occ || (!isStaff(user) && occ.coachId !== user.id)) throw new NotFoundException('Class not found.');
      // No medical notes or contact details here: a roster is for running the class. A lapsed office hold is not on it.
      const bookings = (
        await c.query(
          `SELECT b.id, b.status, b.pay_with AS "payWith", b.created_at AS "createdAt", r.id AS "riderId", r.full_name AS "riderName", r.level,
                  coalesce((SELECT rp.number FROM rider_packages rp WHERE rp.id = b.rider_package_id), b.ride_number) AS "packageNumber",
                  b.source, b.number, b.series_id AS "seriesId", b.in_review AS "inReview", b.pay_at_session AS "payAtSession", b.attendance, b.actual_horse_id AS "horseId", b.lesson_outcome AS "outcome", b.skills_practised AS "skillIds", b.instructor_notes AS "notes", b.hold_expires_at AS "holdExpiresAt", (SELECT i.gross_minor FROM invoices i WHERE i.booking_id = b.id AND i.status = 'issued') AS "owedMinor"
             FROM bookings b JOIN riders r ON r.id = b.rider_id
            WHERE b.occurrence_id = $1 AND b.status = ANY($2::booking_status[]) AND (b.status <> $4 OR b.hold_expires_at > now())
            ORDER BY b.created_at LIMIT $3`,
          [occurrenceId, [...LIVE, BOOKING_STATUS.NO_SHOW], LIMITS.bookingsListLimit, BOOKING_STATUS.PENDING_OFFICE_PAYMENT],
        )
      ).rows;
      const waitlist = (
        await c.query(
          `SELECT w.id, w.status, w.joined_at AS "joinedAt", w.offer_expires_at AS "offerExpiresAt", r.id AS "riderId", r.full_name AS "riderName"
             FROM waitlist_entries w JOIN riders r ON r.id = w.rider_id
            WHERE w.occurrence_id = $1 AND w.status = ANY($2) AND (w.status <> $4 OR w.offer_expires_at > now()) ORDER BY w.joined_at, w.id LIMIT $3`,
          [occurrenceId, [WAITLIST_STATUS.ACTIVE, WAITLIST_STATUS.OFFERED], LIMITS.bookingsListLimit, WAITLIST_STATUS.OFFERED],
        )
      ).rows;
      return { occurrence: occ, bookings, waitlist };
    });
  }
}
