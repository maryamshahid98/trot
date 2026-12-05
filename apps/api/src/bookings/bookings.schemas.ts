import { z } from 'zod';
import { CANCEL_CAUSE, CANCEL_CAUSES, CLASS_CANCEL_CAUSES, LIMITS, PAY_WITH, PAY_WITH_VALUES } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';

export const IdParam = z.object({ id: uuid });

/** How a booking is paid. A package is named when paying with one, and never when paying at the office. */
// payAtSession: pay for each date when it comes, rather than now. It only means something when paying at the office.
const payment = { payWith: z.enum(PAY_WITH_VALUES), packageId: uuid.optional(), payAtSession: z.boolean().default(false) };
const packageMatchesPayWith = (v: { payWith: string; packageId?: string }, ctx: z.RefinementCtx) => {
  if (v.payWith === PAY_WITH.PACKAGE && !v.packageId) ctx.addIssue({ code: 'custom', path: ['packageId'], message: 'is required when paying with a package' });
  if (v.payWith === PAY_WITH.OFFICE && v.packageId) ctx.addIssue({ code: 'custom', path: ['packageId'], message: 'must not be given when paying at the office' });
};

export const CreateBooking = z.object({ occurrenceId: uuid, riderId: uuid, ...payment }).superRefine(packageMatchesPayWith);
export const MAX_REPEAT_WEEKS = 12;
export const SeriesPreview = z.object({ occurrenceId: uuid, riderId: uuid, weeks: z.number().int().min(2).max(MAX_REPEAT_WEEKS), ...payment }).superRefine(packageMatchesPayWith);
export const SeriesCreate = z
  .object({ occurrenceIds: z.array(uuid).min(1).max(MAX_REPEAT_WEEKS).refine((v) => new Set(v).size === v.length, 'must not repeat a date'), riderId: uuid, ...payment })
  .superRefine(packageMatchesPayWith);
export const CalendarQuery = z.object({ bookingIds: z.string().transform((s) => s.split(',')).pipe(z.array(uuid).min(1).max(50)).optional() });
const scope = z.enum(['one', 'all']).default('one'); // this date, or every coming date of a weekly booking
export const CancelBooking = z.object({ cause: z.enum(CANCEL_CAUSES).optional(), scope });
export const Reschedule = z.object({ occurrenceId: uuid, scope });
export const ReviewQuery = z.object({ branchId: uuid.optional() });
export const ReviewDecision = z
  .object({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(1).max(LIMITS.reasonMax).optional() })
  .refine((v) => v.decision === 'approve' || !!v.reason, { message: 'a reason is required', path: ['reason'] });
export const SeriesParam = z.object({ seriesId: uuid });
export const RosterQuery = z.object({ occurrenceId: uuid });
/** The Bookings screen's list. Without "from" and "to" it covers every date. */
export const RegisterQuery = z.object({
  branchId: uuid.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  q: z.string().trim().max(LIMITS.searchMax).optional(),
  order: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const AcceptOffer = z.object(payment).superRefine(packageMatchesPayWith);
export const CompleteClass = z.object({ markRemainingNoShow: z.boolean().default(false) });
export const CancelClass = z.object({
  reason: z.string().trim().min(1, 'a reason is required').max(LIMITS.reasonMax),
  cause: z.enum(CLASS_CANCEL_CAUSES).default(CANCEL_CAUSE.CLUB),
});

export const LessonRecord = z.object({
  horseId: uuid.nullable().optional(),
  outcome: z.string().trim().max(2000).nullable().optional(),
  skillIds: z.array(uuid).max(100).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});
export const MarkAttendance = z.object({ attendance: z.enum(['present', 'late', 'absent']) });
export const SetAttendance = z.object({ attendance: z.enum(['present', 'late', 'absent', 'excused']), reason: z.string().trim().min(1).max(LIMITS.reasonMax).optional() });
