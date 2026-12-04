import { z } from 'zod';
import { CREATABLE_OCCURRENCE_STATUSES, LEVELS, LIMITS, OCCURRENCE_STATUS } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { isoTime } from '../common/schemas.ts';

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date such as 2026-12-01').refine((s) => !Number.isNaN(Date.parse(s)), 'must be a real date');

const fields = {
  name: z.string().trim().min(1).max(LIMITS.rideTypeNameMax),
  description: z.string().trim().max(LIMITS.rideDescriptionMax).nullable(),
  priceMinor: z.number().int().min(0).max(LIMITS.priceMaxMinor),
  /** A discount off the price, in whole per cent. It is taken off when a ride is scheduled; rides already scheduled keep their price. */
  discountPercent: z.number().int().min(0).max(100),
  /** How many rides of a package one of these takes. */
  packageAdjust: z.number().int().min(1).max(20),
  /** Only a package sold for this ride type can pay for it. */
  ownPackageOnly: z.boolean(),
  /** Ridden in an arena, or outdoors (beach, desert). */
  inArena: z.boolean(),
  /** The arenas it can be booked in. Empty means any arena. */
  arenaIds: z.array(uuid).max(50).refine((a) => new Set(a).size === a.length, 'must not repeat an arena'),
  /** Outdoor only, and not required. */
  location: z.string().trim().max(60).nullable(),
  outdoorCapacity: z.number().int().min(1).max(100).nullable(),
  durationMinutes: z.number().int().min(LIMITS.rideDurationMinMinutes).max(LIMITS.rideDurationMaxMinutes),
  minLevel: z.enum(LEVELS),
  minAgeYears: z.number().int().min(0).max(LIMITS.rideMinAgeMax).nullable(),
  activeFrom: isoDay.nullable(),
  activeTo: isoDay.nullable(),
  arenaId: uuid.nullable(),
  maxRiderWeightKg: z.number().int().min(10).max(250).nullable(),
  bookUntilHours: z.number().int().min(0).max(720).nullable(),
  cancelHours: z.number().int().min(0).max(720).nullable(),
  /** Whether it may run in any arena, at that arena's level. */
  anyArena: z.boolean(),
  /** A rider may take it once only. */
  trial: z.boolean(),
  /** Every ride needs a horse. Older clients may still send true; false is refused. */
  horseRequired: z.literal(true, { error: 'every ride needs a horse' }),
};

export const IdParam = z.object({ id: uuid });
export const ListRideTypes = z.object({ branchId: uuid.optional(), includeInactive: z.enum(['true', 'false']).default('true') });

export const CreateRideType = z.object({
  branchId: uuid.optional(),
  anyArena: fields.anyArena.optional(),
  packageAdjust: fields.packageAdjust.optional(),
  ownPackageOnly: fields.ownPackageOnly.optional(),
  inArena: fields.inArena.optional(),
  arenaIds: fields.arenaIds.optional(),
  location: fields.location.optional(),
  outdoorCapacity: fields.outdoorCapacity.optional(),
  trial: fields.trial.optional(),
  name: fields.name,
  description: fields.description.optional(),
  priceMinor: fields.priceMinor,
  discountPercent: fields.discountPercent.optional(),
  durationMinutes: fields.durationMinutes,
  minLevel: fields.minLevel.default(LEVELS[0]),
  minAgeYears: fields.minAgeYears.optional(),
  activeFrom: fields.activeFrom.optional(),
  activeTo: fields.activeTo.optional(),
  arenaId: fields.arenaId.optional(),
  maxRiderWeightKg: fields.maxRiderWeightKg.optional(),
  bookUntilHours: fields.bookUntilHours.optional(),
  cancelHours: fields.cancelHours.optional(),
  horseRequired: fields.horseRequired.optional(),
});

export const UpdateRideType = z
  .object({ ...fields, active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');

/** A ride is scheduled from a ride type: the type sets the price, length, level and minimum age. */
export const CreateRide = z.object({
  branchId: uuid.optional(),
  rideTypeId: uuid,
  /** The route or location. Rides use the branch's arena list for places (Beach, Desert trail, Main arena...). */
  arenaId: uuid,
  /** The guide or instructor. */
  coachId: uuid,
  startsAt: isoTime,
  /** Optional. Never more than the ride type allows. */
  capacity: z.number().int().min(1).optional(),
  /** A ride starts as a draft, because its horses are assigned before it is published. */
  status: z.enum(CREATABLE_OCCURRENCE_STATUSES).default(OCCURRENCE_STATUS.DRAFT),
  override: z.object({ reason: z.string().trim().min(1, 'a reason is required').max(LIMITS.overrideReasonMax) }).optional(),
});
