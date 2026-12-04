import { z } from 'zod';
import { ADJUSTMENT_KINDS, LEVELS, LIMITS, OFFICE_METHODS, PAYMENT_METHODS, SETTABLE_PACKAGE_STATUSES } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { isoDayOrTime } from '../common/schemas.ts';

const reason = z.string().trim().min(1, 'a reason is required').max(LIMITS.reasonMax);
const money = z.number().int().min(0).max(LIMITS.priceMaxMinor);
const isoDay = isoDayOrTime;

export const IdParam = z.object({ id: uuid });

const packageTypeFields = {
  name: z.string().trim().min(1).max(LIMITS.packageTypeNameMax),
  classes: z.number().int().min(1).max(LIMITS.packageClassesMax),
  priceMinor: money,
  /** Days the rides can be used for. Empty means they do not expire. */
  validDays: z.number().int().min(1).max(LIMITS.packageValidDaysMax).nullable().optional(),
  /** The ride types the package pays for. None means any ride. */
  coversRideTypeIds: z.array(uuid).max(50).optional(),
  /** Taken off the price when it is sold, unless the sale says otherwise. */
  discountMinor: money.optional(),
};
/** Which levels the package is for. A package belongs to the rider it was sold to, and pays for any class or ride of those levels. */
const packageLimits = { levels: z.array(z.enum(LEVELS)).optional() };
export const CreatePackageType = z.object({ branchId: uuid.optional(), ...packageTypeFields, ...packageLimits });
export const UpdatePackageType = z
  .object({ ...packageTypeFields, ...packageLimits, active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');
export const ListPackageTypes = z.object({ branchId: uuid.optional(), includeInactive: z.enum(['true', 'false']).default('false') });

const terminalRef = z.string().trim().min(1).max(64).optional();
/** `amountMinor` is what is paid now; left out, the whole total. */
/** What is sold: a package from the price list, or one ride of a ride type. */
export const SellPackage = z.object({ packageTypeId: uuid.optional(), rideTypeId: uuid.optional(), method: z.enum(OFFICE_METHODS), amountMinor: money.optional(), discountMinor: money.optional(), terminalRef })
  .refine((v) => !v.packageTypeId !== !v.rideTypeId, { message: 'choose a package or a ride', path: ['packageTypeId'] });
export const PayPackage = z.object({ method: z.enum(OFFICE_METHODS), amountMinor: money, terminalRef });
export const AdjustPackage = z.object({
  delta: z.number().int().min(-LIMITS.adjustClassesMax).max(LIMITS.adjustClassesMax).refine((n) => n !== 0, 'must not be zero'),
  reason,
});
export const SetPackageStatus = z.object({ status: z.enum(SETTABLE_PACKAGE_STATUSES), reason });

export const RecordPayment = z.object({ method: z.enum(OFFICE_METHODS), amountMinor: money, terminalRef });
export const ConfirmUnpaid = z.object({ reason });

export const ListReceipts = z.object({
  branchId: uuid.optional(),
  riderId: uuid.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  from: isoDay.optional(),
  to: isoDay.optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.receiptsListMax).default(LIMITS.receiptsListDefault),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const CreateAdjustment = z.object({
  kind: z.enum(ADJUSTMENT_KINDS),
  amountMinor: z.number().int().refine((n) => n !== 0, 'must not be zero').refine((n) => Math.abs(n) <= LIMITS.priceMaxMinor, 'is too large'),
  reason,
});
