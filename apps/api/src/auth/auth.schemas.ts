import { z } from 'zod';
import { LIMITS } from '../config/constants.ts';
import { uuid } from '../schedule/schedule.schemas.ts';

export const LoginBody = z.object({
  identifier: z.string().trim().min(LIMITS.identifierMin).max(LIMITS.identifierMax), // email or phone
  password: z.string().min(1).max(LIMITS.passwordMax),
});
export const RefreshBody = z.object({ refreshToken: z.string().min(LIMITS.refreshTokenMin).max(LIMITS.refreshTokenMax) });
export const ChangePasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(LIMITS.passwordMax),
    newPassword: z.string().min(LIMITS.newPasswordMin, `must be at least ${LIMITS.newPasswordMin} characters`).max(LIMITS.newPasswordMax),
  })
  .refine((v) => v.newPassword !== v.currentPassword, { message: 'must be different from the current password', path: ['newPassword'] });

export const RegisterBody = z
  .object({
    fullName: z.string().trim().min(1).max(LIMITS.nameMax),
    email: z.string().trim().toLowerCase().email().max(LIMITS.identifierMax).optional(),
    phone: z.string().trim().regex(new RegExp(`^\\+?[0-9]{${LIMITS.phoneMin},${LIMITS.phoneMax}}$`), 'must be digits only, with an optional leading +').optional(),
    branchId: uuid.optional(),
  })
  .refine((v) => !!v.email !== !!v.phone, { message: 'give an email or a phone number, one of the two', path: ['email'] });
export const GoogleBody = z.object({ credential: z.string().min(20).max(4096), branchId: uuid.optional() });

export const ForgotBody = z.object({ identifier: z.string().trim().min(LIMITS.identifierMin).max(LIMITS.identifierMax) });
export const ResetBody = ForgotBody.extend({
  code: z.string().trim().regex(/^\d{6}$/, 'must be the 6 digits you were sent'),
  newPassword: z.string().min(LIMITS.newPasswordMin, `must be at least ${LIMITS.newPasswordMin} characters`).max(LIMITS.newPasswordMax),
});
