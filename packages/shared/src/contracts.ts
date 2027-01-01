import { z } from 'zod';

/** Accepts the ways Indians type a mobile number and normalises to E.164 +91. */
export const indianMobile = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, '').replace(/^(?:\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, ''))
  .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'))
  .transform((v) => `+91${v}`);
export const language = z.enum(['en', 'hi']);
export const uuid = z.uuid();

export const otpRequestInput = z.object({
  phone: indianMobile,
  /** A code works only for what it was asked for: a GUEST code can open a guest session, never an account. */
  purpose: z.enum(['LOGIN', 'GUEST', 'CHANGE_PHONE', 'RECOVER']).default('LOGIN'),
});
export const otpRequestOutput = z.object({
  challengeId: uuid,
  expiresInSeconds: z.number().int(),
  resendInSeconds: z.number().int(),
});
export const otpVerifyInput = z.object({
  challengeId: uuid,
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
/** The code for the new number, together with the recovery code written down earlier. */
export const recoverInput = otpVerifyInput.extend({
  recoveryCode: z
    .string()
    .max(60)
    // People write 0 for O and 1 for I, and leave out the lines between the groups.
    .transform((v) =>
      v
        .toUpperCase()
        .replace(/O/g, '0')
        .replace(/[IL]/g, '1')
        .replace(/[^0-9A-Z]/g, ''),
    )
    .pipe(z.string().length(20, 'Enter all 20 letters and digits of the recovery code')),
});
export const recoveryView = z.object({ madeAt: z.iso.datetime().nullable() });
/** Shown once. Kramik keeps only its digest. */
export const recoveryCode = z.object({ code: z.string() });
export const updateMeInput = z
  .object({
    name: z.string().trim().min(1).max(80).nullable(),
    email: z.email().max(254).nullable(),
    language,
  })
  .partial()
  .strict();

export const membershipView = z.object({
  role: z.string(),
  businessId: uuid.nullable(),
  businessName: z.string().nullable(),
  branchId: uuid.nullable(),
  permissions: z.array(z.string()),
});
export const meOutput = z.object({
  id: uuid,
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  language,
  memberships: z.array(membershipView),
});
export const sessionView = z.object({
  id: uuid,
  createdAt: z.iso.datetime(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});
export const categoryView = z.object({
  id: uuid,
  slug: z.string(),
  name: z.string(),
  nameHi: z.string().nullable(),
  icon: z.string().nullable(),
  /** False while a category awaits its operational and verification checks. */
  bookable: z.boolean(),
});
export const providerBranchView = z.object({
  id: uuid,
  name: z.string(),
  locality: z.string(),
  city: z.string(),
  availability: z.string(),
  /** False while a new branch waits for review. */
  active: z.boolean(),
  businessId: uuid,
  businessName: z.string(),
  verificationStatus: z.string(),
  /** How customers can book here, for example to show the drop-off page only where it is used. */
  modes: z.array(z.string()),
});

export type OtpRequestOutput = z.infer<typeof otpRequestOutput>;
export type RecoveryView = z.infer<typeof recoveryView>;
export type Me = z.infer<typeof meOutput>;
export type SessionView = z.infer<typeof sessionView>;
export type CategoryView = z.infer<typeof categoryView>;
export type ProviderBranchView = z.infer<typeof providerBranchView>;
export type UpdateMeInput = z.infer<typeof updateMeInput>;
