import { z } from 'zod';
import { FORMATS, HORSE_STATUSES, LEVELS, LIMITS } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { isoTime } from '../common/schemas.ts';

const reason = z.string().trim().min(1, 'a reason is required').max(LIMITS.reasonMax);

const levels = z.array(z.enum(LEVELS)).min(1).max(LEVELS.length).refine((a) => new Set(a).size === a.length, 'must not repeat a level');
const fields = {
  name: z.string().trim().min(1).max(LIMITS.horseNameMax),
  notes: z.string().trim().max(LIMITS.notesMax).nullable(),
};
const label_ = z.string().trim().max(120).nullable().optional();
const whole = (min: number, max: number) => z.number().int().min(min).max(max).nullable().optional();
/** Identity, stabling and safety limits (HOR-001..003). */
const profile = {
  owner: label_, stable: label_, stall: label_,
  maxRiderWeightKg: whole(10, 250), minRiderAge: whole(0, 99), maxSessionsPerDay: whole(1, 20), maxSessionsPerWeek: whole(1, 100), minRestMinutes: whole(0, 720),
  formats: z.array(z.enum(FORMATS)).optional(),
  /**
   * The levels the horse works at. Its riders and limits come from the club's settings for those levels (the strictest limit applies).
   * `suitableLevels` and a single `level` are older spellings of the same thing and are still accepted.
   */
  levels: levels.optional(),
  suitableLevels: levels.optional(),
  level: z.enum(LEVELS).optional(),
  /** The types of ride the horse is approved for (beach, desert). Empty means any ride. */
  rideTypeIds: z.array(uuid).max(LIMITS.horseRideTypesMax).refine((a) => new Set(a).size === a.length, 'must not repeat a ride type').optional(),
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date such as 2026-12-01');
export const CARE_KINDS = ['health', 'vaccination', 'farrier', 'medication', 'care'] as const;
export const AddCare = z.object({ kind: z.enum(CARE_KINDS), happenedOn: day, dueOn: day.nullable().optional(), notes: z.string().trim().max(LIMITS.notesMax).nullable().optional() });

export const IdParam = z.object({ id: uuid });
export const AssignmentParams = z.object({ id: uuid, assignmentId: uuid });

export const CreateHorse = z
  .object({ ...profile, branchId: uuid.optional(), name: fields.name, notes: fields.notes.optional() })
  .refine((v) => v.levels !== undefined || v.suitableLevels !== undefined || v.level !== undefined, { message: 'choose at least one level', path: ['levels'] });
/** The levels a request asks for, whichever way it spells them; undefined when it does not mention them. */
export const askedLevels = (b: { levels?: string[]; suitableLevels?: string[]; level?: string }): string[] | undefined => b.levels ?? b.suitableLevels ?? (b.level ? [b.level] : undefined);
export const UpdateHorse = z
  .object({ ...fields, ...profile })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');
export const ListHorses = z.object({
  branchId: uuid.optional(),
  /** One status, or several separated by commas. */
  status: z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean)).pipe(z.array(z.enum(HORSE_STATUSES as [string, ...string[]])).min(1)).optional(),
  q: z.string().trim().max(LIMITS.searchMax).optional(),
  /** A page of the list. Without a limit the list is whole (up to the usual maximum), as the pickers need it. */
  limit: z.coerce.number().int().min(1).max(LIMITS.horseListMax).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const SetHorseStatus = z.object({ status: z.enum(HORSE_STATUSES as [string, ...string[]]), reason: reason.optional() });
export const WorkloadQuery = z.object({ from: isoTime, to: isoTime });

export const AssignHorse = z.object({
  horseId: uuid,
  riderId: uuid.optional(),
  override: z.object({ reason }).optional(),
});
/** A swap keeps the rider of the old assignment, so only the new horse is named. */
export const ReplaceHorse = z.object({ horseId: uuid, override: z.object({ reason }).optional() });
/**
 * Replace a horse on all of its upcoming sessions at once: name one horse, or let the system pick for each session.
 * `until` (a day, in the club's time zone) leaves later sessions alone, for a horse that is only out for a while.
 * `preview` shows what would happen and changes nothing. There is no `override`: workload and safety rules are never bypassed in bulk.
 */
export const ReplaceAll = z
  .object({
    horseId: uuid.optional(),
    auto: z.boolean().optional(),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date such as 2026-12-01').optional(),
    preview: z.boolean().default(false),
  })
  .refine((v) => (v.horseId !== undefined) !== (v.auto === true), { message: 'name one horse, or choose automatic, not both', path: ['horseId'] });
/** Which horses are free for one rider in these sessions. */
export const FreeQuery = z.object({ riderId: uuid, ids: z.string().transform((s) => s.split(',')).pipe(z.array(uuid).min(1).max(50)) });
export const SuggestQuery = z.object({ riderId: uuid.optional() });
