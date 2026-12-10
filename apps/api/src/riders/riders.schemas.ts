import { z } from 'zod';
import { DOC_KINDS, LEVELS, LIMITS, RELATIONS, SETTABLE_RIDER_STATUSES, RIDER_STATUSES } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';
import { isoTime } from '../common/schemas.ts';

const plain = (max: number) => z.string().trim().min(1).max(max);

/** A real calendar date, not in the future, not absurdly old. */
export const birthDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must look like 2015-05-30')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, 'is not a real date')
  .refine((s) => Date.parse(`${s}T00:00:00Z`) <= Date.now(), 'cannot be in the future')
  .refine((s) => Number(s.slice(0, 4)) >= LIMITS.earliestBirthYear, 'is too long ago');

const phoneNumber = plain(40).refine((s) => /^\+?[0-9 ()-]+$/.test(s) && s.replace(/\D/g, '').length >= 3, 'must be a phone number, for example +971500000000');
const emergencyContact = z.object({ name: plain(LIMITS.nameMax), phone: phoneNumber, relationship: plain(60).optional() }).strict();
const notes = z.string().trim().max(LIMITS.notesMax);

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date such as 2026-12-01').refine((s) => !Number.isNaN(Date.parse(s)), 'must be a real date');
/** What the desk records about a rider beyond name and birth date (CUS-003). */
const about = {
  heightCm: z.number().int().min(50).max(250).nullable().optional(),
  weightKg: z.number().int().min(10).max(250).nullable().optional(),
  ridingExperience: notes.nullable().optional(),
  preferences: notes.nullable().optional(),
  restrictions: notes.nullable().optional(),
  phone: phoneNumber.nullable().optional(),
  email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
};
export const WaiverQuery = z.object({ branchId: uuid.optional() });
export const PublishWaiver = z.object({ branchId: uuid.optional(), version: plain(40), body: z.string().trim().min(1).max(20_000), requiresResign: z.boolean().default(true) });
const guardianFlags = { relationship: plain(60).nullable().optional(), hasAuthority: z.boolean().optional(), isPrimary: z.boolean().optional(), isBilling: z.boolean().optional(), isEmergency: z.boolean().optional() };
export const UpdateGuardian = z.object(guardianFlags).refine((v) => Object.keys(v).length > 0, 'send at least one field to change');

export const CreateRider = z.object({
  ...about,
  branchId: uuid.optional(),
  fullName: plain(LIMITS.nameMax),
  dateOfBirth: birthDate,
  relation: z.enum(RELATIONS).optional(), // customers say whether this is themselves or a child
  emergencyContact: emergencyContact.optional(),
  medicalNotes: notes.optional(),
  allergies: notes.optional(),
  guardianAccountId: uuid.optional(), // staff only
  /** Staff only: the parent of a child, who signs in online with this email. */
  parent: z.object({ name: plain(LIMITS.nameMax), email: z.string().trim().toLowerCase().email().max(254), phone: phoneNumber.optional() }).optional(),
  isWalkIn: z.boolean().optional(), // staff only
  level: z.enum(LEVELS).optional(), // staff only: where the rider starts
  allowLogin: z.boolean().optional(), // staff only: whether an adult added with an email may sign in
  confirmDuplicate: z.boolean().optional(), // staff only: save although a rider with this name and birth date exists
});

/** One rider of a family. */
const member = { dateOfBirth: birthDate, weightKg: z.number().int().min(10).max(250), level: z.enum(LEVELS) };

/** Staff register a family in one go: the parent who holds the account, the children, and the parent too if they ride. */
export const CreateFamily = z.object({
  branchId: uuid.optional(),
  parent: z.union([
    z.object({ accountId: uuid }).strict(), // a parent already on file
    z.object({ name: plain(LIMITS.nameMax), phone: phoneNumber, email: z.string().trim().toLowerCase().email().max(254).optional(), allowLogin: z.boolean() }).strict()
      .refine((p) => !p.allowLogin || !!p.email, { message: 'an email is needed to sign in online', path: ['email'] }),
  ]),
  children: z.array(z.object({ fullName: plain(LIMITS.nameMax), ...member }).strict()).max(10),
  parentRides: z.object(member).strict().optional(),
  confirmDuplicate: z.boolean().optional(),
}).refine((f) => f.children.length > 0 || !!f.parentRides, { message: 'add a child, or the parent who rides', path: ['children'] });
export const SetLogin = z.object({ accountId: uuid, allowLogin: z.boolean() });
export const LoginEmail = z.object({ accountId: uuid });
/** The account behind a rider: their own, or a parent's. Without accountId, an adult with an email gets one. */
export const SaveAccount = z.object({
  accountId: uuid.optional(),
  fullName: plain(LIMITS.nameMax).optional(),
  phone: phoneNumber.nullable().optional(),
  email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
  allowLogin: z.boolean().optional(),
});

export const UpdateRiderCustomer = z
  .object({ fullName: plain(LIMITS.nameMax), emergencyContact: emergencyContact.nullable(), medicalNotes: notes.nullable(), allergies: notes.nullable() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');
export const UpdateRiderStaff = z
  .object({ fullName: plain(LIMITS.nameMax), dateOfBirth: birthDate, emergencyContact: emergencyContact.nullable(), medicalNotes: notes.nullable(), allergies: notes.nullable(), ...about })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change');

// A level normally changes through an approved assessment. This is for correcting a mistake, so the reason is required.
/** `cancelRides`: the manager has seen the rides still ahead and wants them cancelled. */
export const SetLevel = z.object({ level: z.enum(LEVELS), reason: plain(LIMITS.reasonMax), cancelRides: z.boolean().default(false) });
export const LevelPreview = z.object({ level: z.enum(LEVELS) });
export const SetStatus = z.object({ status: z.enum(SETTABLE_RIDER_STATUSES), reason: plain(LIMITS.reasonMax).optional(), from: day.optional(), until: day.optional() });

export const ListRiders = z.object({
  branchId: uuid.optional(),
  q: z.string().trim().max(LIMITS.searchMax).optional(),
  status: z.enum(RIDER_STATUSES as [string, ...string[]]).optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.ridersListMax).default(LIMITS.ridersListDefault),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** The desk's list: riders with their families. Pages count families, so one is never cut in two. */
export const RiderDirectory = ListRiders.extend({ view: z.enum(['all', 'adults', 'parents', 'children']).default('all') });

export const IdParam = z.object({ id: uuid });
export const GuardianParams = z.object({ id: uuid, accountId: uuid });
export const AddGuardian = z.object({ accountId: uuid, ...guardianFlags });

export const SubmitDocument = z.object({
  kind: z.enum(DOC_KINDS as [string, ...string[]]),
  fileRef: plain(LIMITS.fileRefMax).optional(),
  signedAt: isoTime.optional(),
  expiresAt: isoTime.optional(),
});
export const RejectDocument = z.object({ reason: plain(LIMITS.reasonMax) });
