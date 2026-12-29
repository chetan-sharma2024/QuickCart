import { z } from 'zod';
import {
  AccountTokenPurposeSchema,
  AccountLinkProviderSchema,
  ModifiableUserStatusSchema,
  StaffRoleSchema,
  UserRoleSchema,
  UserStatusSchema,
} from './enums.js';
import { DeliveryAddressSchema } from './checkout.js';
import {
  EmailSchema,
  GeoPointSchema,
  IsoDateSchema,
  ObjectIdSchema,
  PhoneE164Schema,
  VersionSchema,
  trimmedStringSchema,
} from './primitives.js';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const PASSWORD_POLICY = {
  minLength: PASSWORD_MIN_LENGTH,
  maxLength: PASSWORD_MAX_LENGTH,
  requireLetterAndNumber: true,
  description: `Use ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters including at least one letter and one number.`,
} as const;

export const PasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`)
  .refine((val) => /[a-zA-Z]/.test(val) && /\d/.test(val), {
    message: 'Password must include at least one letter and one number',
  });

export const VerificationTokenInputSchema = z
  .string()
  .trim()
  .min(16, 'Verification token is invalid')
  .max(512, 'Verification token is invalid')
  .regex(/^[A-Za-z0-9_-]+$/, 'Verification token format is invalid');

export const OtpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Verification code must be a 6-digit numeric code');

export const RegisterInputSchema = z.strictObject({
  name: trimmedStringSchema(2, 80, 'Full name'),
  email: EmailSchema,
  password: PasswordSchema,
});
export type RegisterInput = z.infer<typeof RegisterInputSchema>;

export const VerifyEmailInputSchema = z.strictObject({
  token: VerificationTokenInputSchema,
});
export type VerifyEmailInput = z.infer<typeof VerifyEmailInputSchema>;

export const ResendVerificationInputSchema = z.strictObject({
  email: EmailSchema,
});
export type ResendVerificationInput = z.infer<typeof ResendVerificationInputSchema>;

export const ForgotPasswordInputSchema = z.strictObject({
  email: EmailSchema,
});
export type ForgotPasswordInput = z.infer<typeof ForgotPasswordInputSchema>;

export const ResetPasswordInputSchema = z.strictObject({
  token: VerificationTokenInputSchema,
  newPassword: PasswordSchema,
});
export type ResetPasswordInput = z.infer<typeof ResetPasswordInputSchema>;

export const UpdateMeInputSchema = z
  .strictObject({
    name: trimmedStringSchema(2, 80, 'Full name').optional(),
    email: EmailSchema.optional(),
    phone: PhoneE164Schema.nullable().optional(),
    avatarUploadRef: trimmedStringSchema(16, 2048, 'Avatar upload reference').nullable().optional(),
    defaultDeliveryAddress: DeliveryAddressSchema.nullable().optional(),
    defaultDeliveryLocation: GeoPointSchema.nullable().optional(),
    expectedVersion: VersionSchema,
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.email !== undefined ||
      value.phone !== undefined ||
      value.avatarUploadRef !== undefined ||
      value.defaultDeliveryAddress !== undefined ||
      value.defaultDeliveryLocation !== undefined,
    {
      message: 'Provide at least one profile field to update',
    },
  );
export type UpdateMeInput = z.infer<typeof UpdateMeInputSchema>;

export const VerifyPhoneInputSchema = z.strictObject({
  code: OtpCodeSchema,
});
export type VerifyPhoneInput = z.infer<typeof VerifyPhoneInputSchema>;

export const StaffActivateInputSchema = z.strictObject({
  token: VerificationTokenInputSchema,
  name: trimmedStringSchema(2, 80, 'Full name'),
  password: PasswordSchema,
  phone: PhoneE164Schema,
});
export type StaffActivateInput = z.infer<typeof StaffActivateInputSchema>;

export const AdminUsersListQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
});
export type AdminUsersListQuery = z.infer<typeof AdminUsersListQuerySchema>;

export const StaffInviteInputSchema = z.strictObject({
  email: EmailSchema,
  role: StaffRoleSchema,
  name: trimmedStringSchema(2, 80, 'Full name').optional(),
  phone: PhoneE164Schema.optional(),
});
export type StaffInviteInput = z.infer<typeof StaffInviteInputSchema>;

export const ResendStaffInviteInputSchema = z.strictObject({
  expectedVersion: VersionSchema,
});
export type ResendStaffInviteInput = z.infer<typeof ResendStaffInviteInputSchema>;

export const UpdateUserStatusInputSchema = z.strictObject({
  status: ModifiableUserStatusSchema,
  reason: trimmedStringSchema(3, 300, 'Reason'),
  expectedVersion: VersionSchema,
});
export type UpdateUserStatusInput = z.infer<typeof UpdateUserStatusInputSchema>;

export const UserSelfSchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 80, 'Full name'),
  email: EmailSchema,
  role: UserRoleSchema,
  status: UserStatusSchema,
  emailVerifiedAt: IsoDateSchema.nullable(),
  phone: PhoneE164Schema.nullable(),
  phoneVerifiedAt: IsoDateSchema.nullable(),
  avatarUrl: z.string().url().nullable(),
  googleLinked: z.boolean(),
  hasPassword: z.boolean(),
  isAvailable: z.boolean(),
  defaultDeliveryAddress: DeliveryAddressSchema.nullable().optional(),
  defaultDeliveryLocation: GeoPointSchema.nullable().optional(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type UserSelf = z.infer<typeof UserSelfSchema>;

export const UserAdminSchema = z.strictObject({
  id: ObjectIdSchema,
  name: trimmedStringSchema(2, 80, 'Full name'),
  email: EmailSchema,
  role: UserRoleSchema,
  status: UserStatusSchema,
  emailVerifiedAt: IsoDateSchema.nullable(),
  phone: PhoneE164Schema.nullable(),
  phoneVerifiedAt: IsoDateSchema.nullable(),
  avatarUrl: z.string().url().nullable(),
  isAvailable: z.boolean(),
  isOnline: z.boolean(),
  activeOrderId: ObjectIdSchema.nullable(),
  activeAssignmentId: ObjectIdSchema.nullable(),
  hasActiveTripLock: z.boolean(),
  lastLoginAt: IsoDateSchema.nullable(),
  lastSeenAt: IsoDateSchema.nullable(),
  activatedAt: IsoDateSchema.nullable(),
  suspendedAt: IsoDateSchema.nullable(),
  suspensionReason: z.string().nullable(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type UserAdmin = z.infer<typeof UserAdminSchema>;

export const AdminUserDetailSchema = z.strictObject({
  user: UserAdminSchema,
  recentOrders: z.array(z.unknown()).max(10),
  recentAssignments: z.array(z.unknown()).max(10),
});
export type AdminUserDetail = z.infer<typeof AdminUserDetailSchema>;

export const RegisterResponseSchema = z.strictObject({
  activationRequired: z.literal(true),
  verificationSent: z.boolean(),
});
export type RegisterResponse = z.infer<typeof RegisterResponseSchema>;

export const VerifyEmailResponseSchema = z.strictObject({
  verified: z.literal(true),
  status: UserStatusSchema,
});
export type VerifyEmailResponse = z.infer<typeof VerifyEmailResponseSchema>;

export const AcceptedResponseSchema = z.strictObject({
  accepted: z.literal(true),
});
export type AcceptedResponse = z.infer<typeof AcceptedResponseSchema>;

export const ResetPasswordResponseSchema = z.strictObject({
  reset: z.literal(true),
});
export type ResetPasswordResponse = z.infer<typeof ResetPasswordResponseSchema>;

export const PhoneCodeResponseSchema = z.strictObject({
  accepted: z.literal(true),
  retryAfterSeconds: z.number().int().min(1).max(3600),
});
export type PhoneCodeResponse = z.infer<typeof PhoneCodeResponseSchema>;

export const VerifyPhoneResponseSchema = z.strictObject({
  phoneVerifiedAt: IsoDateSchema,
});
export type VerifyPhoneResponse = z.infer<typeof VerifyPhoneResponseSchema>;

export const StaffActivateResponseSchema = z.strictObject({
  status: UserStatusSchema,
  verificationRequired: z.boolean(),
});
export type StaffActivateResponse = z.infer<typeof StaffActivateResponseSchema>;

export const StaffInviteResponseSchema = z.strictObject({
  userId: ObjectIdSchema,
  status: UserStatusSchema,
  inviteExpiresAt: IsoDateSchema,
});
export type StaffInviteResponse = z.infer<typeof StaffInviteResponseSchema>;

export const ResendStaffInviteResponseSchema = z.strictObject({
  accepted: z.literal(true),
  inviteExpiresAt: IsoDateSchema,
});
export type ResendStaffInviteResponse = z.infer<typeof ResendStaffInviteResponseSchema>;

export const AccountLinkDescriptorSchema = z.strictObject({
  provider: AccountLinkProviderSchema,
  linkedAt: IsoDateSchema,
});

export const AccountMessageDecryptedPayloadSchema = z.strictObject({
  recipientEmail: EmailSchema.optional(),
  recipientPhone: PhoneE164Schema.optional(),
  recipientName: trimmedStringSchema(1, 80, 'Recipient name'),
  purpose: AccountTokenPurposeSchema,
  actionUrl: z.string().url().optional(),
  otpCode: OtpCodeSchema.optional(),
  expiresAtIso: IsoDateSchema,
  invitedRole: StaffRoleSchema.optional(),
});
export type AccountMessageDecryptedPayload = z.infer<typeof AccountMessageDecryptedPayloadSchema>;

export const STAGE_03_ERROR_CODES = [
  'EMAIL_EXISTS',
  'TOKEN_INVALID',
  'TOKEN_EXPIRED_OR_USED',
  'ACCOUNT_SUSPENDED',
  'PHONE_REQUIRED',
  'CODE_INVALID',
  'CODE_EXPIRED',
  'ATTEMPTS_LIMITED',
  'INVITE_EXPIRED_OR_USED',
  'ACCOUNT_CONFLICT',
  'NOT_PENDING_ACTIVATION',
  'LAST_ADMIN',
  'ACTIVATION_INCOMPLETE',
  'OAUTH_LINK_REQUIRED',
  'SESSION_EXPIRED',
  'CSRF_MISMATCH',
] as const;
export type Stage03ErrorCode = (typeof STAGE_03_ERROR_CODES)[number];
