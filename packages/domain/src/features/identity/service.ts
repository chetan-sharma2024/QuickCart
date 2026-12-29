import { Types } from 'mongoose';
import {
  AdminUsersListQuerySchema,
  ObjectIdSchema,
  computePayloadHash,
  normalizeEmail,
  type AcceptedResponse,
  type AccountMessageDecryptedPayload,
  type AdminUserDetail,
  type AdminUsersListQuery,
  type CorrelationId,
  type DeploymentEnvironment,
  type PaginationMeta,
  type PhoneCodeResponse,
  type RegisterInput,
  type RegisterResponse,
  type ResendStaffInviteInput,
  type ResendStaffInviteResponse,
  type ResendVerificationInput,
  type ResetPasswordInput,
  type ResetPasswordResponse,
  type StaffActivateInput,
  type StaffActivateResponse,
  type StaffInviteInput,
  type StaffInviteResponse,
  type UpdateMeInput,
  type UpdateUserStatusInput,
  type UserAdmin,
  type UserRole,
  type UserSelf,
  type UserStatus,
  type VerifyEmailInput,
  type VerifyEmailResponse,
  type VerifyPhoneInput,
  type VerifyPhoneResponse,
  type ForgotPasswordInput,
} from '@quickcart/contracts';
import {
  AccountMessagingError,
  dispatchAccountMessage,
  encryptAccountMessagePayload,
} from '@quickcart/integrations';
import {
  AccountLinkModel,
  AccountTokenModel,
  AuditLogModel,
  OperationJobModel,
  UserModel,
  appendAuditLog,
  bumpAdminGuardVersion,
  consumeAccountTokenByDigestAtomic,
  countActiveAdmins,
  createAccountLink,
  createAccountToken,
  createUserDocument,
  createUserSession,
  enqueueOperationJob,
  findAccountLinkByProviderSubject,
  findAccountLinkByUser,
  findAccountTokenByDigestLean,
  findAuditLogByOperationKey,
  findUserByEmailWithPasswordHash,
  findUserByIdLean,
  findUserByIdWithPasswordHash,
  findUserByNormalizedEmailLean,
  findUserSessionBySessionIdLean,
  getLatestAccountTokenForUser,
  incrementFailedPhoneOtpAttemptAtomic,
  isMongoDuplicateKeyError,
  listUsersForAdmin,
  revokeActiveAccountTokens,
  revokeAllUserSessionsForUser,
  revokeUserSessionById,
  withTransaction,
  type UserRecord,
} from '@quickcart/persistence';
import {
  computeAccountTokenDigest,
  computeAdminFilterDigest,
  decodeAdminUsersCursor,
  encodeAdminUsersCursor,
  generateNumericOtp,
  generateOpaqueToken,
  generateSessionId,
  hashPassword,
  verifyPasswordConstantTime,
} from './crypto.js';
import { enqueueMediaCleanupForReplacedAsset } from '../media/service.js';
import { verifySignedUploadRef } from '../media/signing.js';
import { toUserAdminDto, toUserSelfDto } from './dto.js';
import { IdentityDomainError } from './errors.js';
import { createInMemorySlidingWindowRateLimiter, type RateLimiter } from './rate-limit.js';

export interface IdentityRuntimeConfig {
  environment: DeploymentEnvironment;
  appOrigin: string;
  accountTokenHmacKey?: string;
  accountMessageEncryptionKey?: string;
  emailProviderKey?: string;
  emailFrom: string;
  smsProviderKey?: string;
  bcryptCost: number;
  sessionMaxAgeSeconds: number;
  heartbeatCutoffSeconds: number;
  emailVerifyTtlMinutes: number;
  passwordResetTtlMinutes: number;
  staffInviteTtlHours: number;
  otpTtlMinutes: number;
  otpMaxAttempts: number;
  otpResendCooldownSeconds: number;
}

export interface IdentityServiceContext {
  config: IdentityRuntimeConfig;
  correlationId: CorrelationId;
  clientIp?: string;
  now?: Date;
  rateLimiter?: RateLimiter;
  dispatchNow?: boolean;
  fetchImpl?: typeof fetch;
}

export interface VerifiedSessionUser {
  userId: string;
  sessionId: string;
  sessionVersion: number;
  role: UserRole;
  status: UserStatus;
  email: string;
  name: string;
}

export interface GoogleAuthOutcome {
  ok: true;
  session: VerifiedSessionUser;
  linkedNewAccount?: boolean;
  createdNewUser?: boolean;
}

const defaultRateLimiter = createInMemorySlidingWindowRateLimiter();

function getLimiter(ctx: IdentityServiceContext): RateLimiter {
  return ctx.rateLimiter ?? defaultRateLimiter;
}

function getNow(ctx: IdentityServiceContext): Date {
  return ctx.now ?? new Date();
}

function addMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}

function addHours(base: Date, hours: number): Date {
  return new Date(base.getTime() + hours * 3_600_000);
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86_400_000);
}

function addSeconds(base: Date, seconds: number): Date {
  return new Date(base.getTime() + seconds * 1_000);
}

function buildActionUrl(appOrigin: string, pathname: string, token: string): string {
  const url = new URL(pathname, appOrigin);
  url.searchParams.set('token', token);
  return url.toString();
}

async function tryDispatchAccountMessageDurable(
  pending: {
    jobId: Types.ObjectId;
    operationKey: string;
    decryptedPayload: AccountMessageDecryptedPayload;
  },
  ctx: IdentityServiceContext,
): Promise<boolean> {
  if (ctx.dispatchNow === false) {
    return true;
  }

  try {
    await dispatchAccountMessage(
      pending.decryptedPayload,
      {
        environment: ctx.config.environment,
        emailProviderKey: ctx.config.emailProviderKey,
        emailFrom: ctx.config.emailFrom,
        smsProviderKey: ctx.config.smsProviderKey,
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      },
      {
        correlationId: ctx.correlationId,
        idempotencyKey: pending.operationKey,
      },
    );

    const now = getNow(ctx);
    await OperationJobModel.updateOne(
      { _id: pending.jobId, jobType: 'AccountMessage' },
      {
        $set: {
          status: 'Completed',
          processedAt: now,
          attemptCount: 1,
        },
        $unset: {
          'payload.encryptedMessageCiphertext': '',
          'payload.encryptedMessageKeyId': '',
        },
      },
    ).exec();
    return true;
  } catch (error: unknown) {
    const safeCode =
      error instanceof AccountMessagingError ? error.code : 'PROVIDER_TEMPORARY_ERROR';
    const retryable = error instanceof AccountMessagingError ? error.retryable : true;
    await OperationJobModel.updateOne(
      { _id: pending.jobId, jobType: 'AccountMessage' },
      {
        $set: {
          status: retryable ? 'Retry' : 'DeadLetter',
          lastErrorCode: safeCode,
          nextAttemptAt: addSeconds(getNow(ctx), 30),
        },
      },
    ).exec();
    return false;
  }
}

function enforceRateLimitOrThrow(
  limiter: RateLimiter,
  key: string,
  limit: number,
  windowSeconds: number,
  now: Date,
  message = 'Too many requests. Please try again later.',
): void {
  const result = limiter.consume(key, limit, windowSeconds, now);
  if (!result.allowed) {
    throw new IdentityDomainError({
      httpStatus: 429,
      code: 'RATE_LIMITED',
      message,
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
}

async function assertActiveAdminActor(
  actorId: string,
  session?: Parameters<typeof findUserByIdLean>[1],
) {
  const parsedId = ObjectIdSchema.safeParse(actorId);
  if (!parsedId.success) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsedId.data, session);
  if (!actor) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }
  return actor;
}

export async function registerCustomer(
  input: RegisterInput,
  ctx: IdentityServiceContext,
): Promise<RegisterResponse> {
  const now = getNow(ctx);
  const limiter = getLimiter(ctx);
  enforceRateLimitOrThrow(
    limiter,
    `register:ip:${ctx.clientIp ?? 'unknown'}`,
    10,
    900,
    now,
    'Too many registration attempts. Please try again shortly.',
  );

  const canonicalEmail = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password, ctx.config.bcryptCost);
  const rawToken = generateOpaqueToken();
  const digestInfo = computeAccountTokenDigest(
    { secret: rawToken, purpose: 'EmailVerify' },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );
  const expiresAt = addMinutes(now, ctx.config.emailVerifyTtlMinutes);
  const purgeAt = addDays(expiresAt, 7);

  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  try {
    await withTransaction(async (session) => {
      const existing = await findUserByNormalizedEmailLean(canonicalEmail, session);
      if (existing) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'EMAIL_EXISTS',
          message: 'An account with this email already exists.',
        });
      }

      const userDoc = await createUserDocument(
        {
          name: input.name,
          email: input.email.trim(),
          normalizedEmail: canonicalEmail,
          passwordHash,
          role: 'customer',
          status: 'PendingActivation',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          sessionVersion: 0,
          version: 0,
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          createdBy: null,
          suspendedBy: null,
          suspendedAt: null,
          suspensionReason: null,
          activatedAt: null,
          lastLoginAt: null,
          lastSeenAt: null,
        },
        session,
      );

      await createAccountToken(
        {
          userId: userDoc._id,
          purpose: 'EmailVerify',
          targetKey: canonicalEmail,
          tokenDigest: digestInfo.digest,
          keyId: digestInfo.keyId,
          expiresAt,
          purgeAt,
          maxAttempts: 1,
          issuedBy: null,
          generation: 1,
        },
        session,
      );

      const actionUrl = buildActionUrl(ctx.config.appOrigin, '/verify-email', rawToken);
      const encrypted = encryptAccountMessagePayload(
        {
          recipientEmail: canonicalEmail,
          recipientName: userDoc.name,
          purpose: 'EmailVerify',
          actionUrl,
          expiresAtIso: expiresAt.toISOString(),
        },
        {
          environment: ctx.config.environment,
          encryptionKey: ctx.config.accountMessageEncryptionKey,
        },
      );

      const opKey = `account-msg:email-verify:${userDoc._id.toHexString()}:1:${digestInfo.digest.slice(0, 12)}`;
      const jobRes = await enqueueOperationJob(
        {
          jobType: 'AccountMessage',
          operationKey: opKey,
          aggregateType: 'User',
          aggregateId: userDoc._id.toHexString(),
          payload: {
            userId: userDoc._id.toHexString(),
            purpose: 'EmailVerify',
            templateKey: 'email_verify',
            encryptedMessageCiphertext: encrypted.ciphertext,
            encryptedMessageKeyId: encrypted.keyId,
          },
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'System',
          actorId: null,
          action: 'user.registered',
          entityType: 'User',
          entityId: userDoc._id.toHexString(),
          after: {
            role: userDoc.role,
            status: userDoc.status,
          },
          correlationId: ctx.correlationId,
          operationKey: `user-register:${userDoc._id.toHexString()}`,
          occurredAt: now,
        },
        session,
      );

      pendingJob = {
        jobId: jobRes.job._id,
        operationKey: opKey,
        decryptedPayload: {
          recipientEmail: canonicalEmail,
          recipientName: userDoc.name,
          purpose: 'EmailVerify',
          actionUrl,
          expiresAtIso: expiresAt.toISOString(),
        },
      };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'EMAIL_EXISTS',
        message: 'An account with this email already exists.',
      });
    }
    throw error;
  }

  const verificationSent = pendingJob
    ? await tryDispatchAccountMessageDurable(pendingJob, ctx)
    : false;

  return {
    activationRequired: true,
    verificationSent,
  };
}

export async function verifyEmailByToken(
  input: VerifyEmailInput,
  ctx: IdentityServiceContext,
): Promise<VerifyEmailResponse> {
  const now = getNow(ctx);
  const digestInfo = computeAccountTokenDigest(
    { secret: input.token, purpose: 'EmailVerify' },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );

  let resultingStatus: UserStatus = 'Active';

  await withTransaction(async (session) => {
    const tokenRecord = await findAccountTokenByDigestLean(
      'EmailVerify',
      digestInfo.digest,
      session,
    );
    if (!tokenRecord) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Verification link is invalid.',
      });
    }

    const user = await findUserByIdWithPasswordHash(tokenRecord.userId, session);
    if (!user) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Verification link is invalid.',
      });
    }

    if (user.status === 'Suspended') {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Account has been suspended.',
      });
    }

    const consumed = await consumeAccountTokenByDigestAtomic(
      {
        purpose: 'EmailVerify',
        tokenDigest: digestInfo.digest,
        now,
        targetKey: user.normalizedEmail,
      },
      session,
    );

    if (!consumed) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'TOKEN_EXPIRED_OR_USED',
        message: 'Verification link has expired, was superseded, or has already been used.',
      });
    }

    const canBecomeActive =
      user.role === 'customer'
        ? true
        : Boolean(user.phone && user.phoneVerifiedAt && user.passwordHash);

    const nextStatus: UserStatus =
      user.status === 'PendingActivation' && canBecomeActive ? 'Active' : user.status;
    resultingStatus = nextStatus;

    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          emailVerifiedAt: now,
          status: nextStatus,
          ...(nextStatus === 'Active' && !user.activatedAt ? { activatedAt: now } : {}),
        },
        $inc: { version: 1 },
      },
      { session },
    ).exec();

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: user._id.toHexString(),
        action: 'user.email.verified',
        entityType: 'User',
        entityId: user._id.toHexString(),
        before: { status: user.status },
        after: { status: nextStatus },
        correlationId: ctx.correlationId,
        operationKey: `email-verify:${consumed._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );
  });

  return {
    verified: true,
    status: resultingStatus,
  };
}

export async function resendEmailVerification(
  input: ResendVerificationInput,
  ctx: IdentityServiceContext,
): Promise<AcceptedResponse> {
  const now = getNow(ctx);
  const canonicalEmail = normalizeEmail(input.email);
  const limiter = getLimiter(ctx);

  enforceRateLimitOrThrow(
    limiter,
    `resend-verify:${canonicalEmail}:${ctx.clientIp ?? 'unknown'}`,
    3,
    300,
    now,
    'Please wait before requesting another verification email.',
  );

  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  await withTransaction(async (session) => {
    const user = await findUserByNormalizedEmailLean(canonicalEmail, session);
    if (!user || user.status === 'Suspended' || user.emailVerifiedAt !== null) {
      return;
    }

    const latestToken = await getLatestAccountTokenForUser(user._id, 'EmailVerify', session);
    if (
      latestToken &&
      latestToken.createdAt.getTime() + ctx.config.otpResendCooldownSeconds * 1000 > now.getTime()
    ) {
      const retryAfterSeconds = Math.ceil(
        (latestToken.createdAt.getTime() +
          ctx.config.otpResendCooldownSeconds * 1000 -
          now.getTime()) /
          1000,
      );
      throw new IdentityDomainError({
        httpStatus: 429,
        code: 'RATE_LIMITED',
        message: 'Verification email was sent recently. Please wait before retrying.',
        retryAfterSeconds: Math.max(1, retryAfterSeconds),
      });
    }

    await revokeActiveAccountTokens(user._id, 'EmailVerify', now, session);

    const nextGeneration = (latestToken?.generation ?? 0) + 1;
    const rawToken = generateOpaqueToken();
    const digestInfo = computeAccountTokenDigest(
      { secret: rawToken, purpose: 'EmailVerify' },
      { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
    );
    const expiresAt = addMinutes(now, ctx.config.emailVerifyTtlMinutes);
    const purgeAt = addDays(expiresAt, 7);

    await createAccountToken(
      {
        userId: user._id,
        purpose: 'EmailVerify',
        targetKey: canonicalEmail,
        tokenDigest: digestInfo.digest,
        keyId: digestInfo.keyId,
        expiresAt,
        purgeAt,
        maxAttempts: 1,
        issuedBy: null,
        generation: nextGeneration,
      },
      session,
    );

    const actionUrl = buildActionUrl(ctx.config.appOrigin, '/verify-email', rawToken);
    const encrypted = encryptAccountMessagePayload(
      {
        recipientEmail: canonicalEmail,
        recipientName: user.name,
        purpose: 'EmailVerify',
        actionUrl,
        expiresAtIso: expiresAt.toISOString(),
      },
      {
        environment: ctx.config.environment,
        encryptionKey: ctx.config.accountMessageEncryptionKey,
      },
    );

    const opKey = `account-msg:email-verify:${user._id.toHexString()}:${nextGeneration}:${digestInfo.digest.slice(0, 12)}`;
    const jobRes = await enqueueOperationJob(
      {
        jobType: 'AccountMessage',
        operationKey: opKey,
        aggregateType: 'User',
        aggregateId: user._id.toHexString(),
        payload: {
          userId: user._id.toHexString(),
          purpose: 'EmailVerify',
          templateKey: 'email_verify',
          encryptedMessageCiphertext: encrypted.ciphertext,
          encryptedMessageKeyId: encrypted.keyId,
        },
      },
      session,
    );

    pendingJob = {
      jobId: jobRes.job._id,
      operationKey: opKey,
      decryptedPayload: {
        recipientEmail: canonicalEmail,
        recipientName: user.name,
        purpose: 'EmailVerify',
        actionUrl,
        expiresAtIso: expiresAt.toISOString(),
      },
    };
  });

  if (pendingJob) {
    await tryDispatchAccountMessageDurable(pendingJob, ctx);
  }

  return { accepted: true };
}

export async function forgotPassword(
  input: ForgotPasswordInput,
  ctx: IdentityServiceContext,
): Promise<AcceptedResponse> {
  const now = getNow(ctx);
  const canonicalEmail = normalizeEmail(input.email);
  const limiter = getLimiter(ctx);

  enforceRateLimitOrThrow(
    limiter,
    `forgot-password:${canonicalEmail}:${ctx.clientIp ?? 'unknown'}`,
    5,
    900,
    now,
    'Too many password reset requests. Please try again later.',
  );

  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  await withTransaction(async (session) => {
    const user = await findUserByEmailWithPasswordHash(canonicalEmail, session);
    if (!user || user.status === 'Suspended' || !user.passwordHash) {
      return;
    }

    await revokeActiveAccountTokens(user._id, 'PasswordReset', now, session);
    const latestToken = await getLatestAccountTokenForUser(user._id, 'PasswordReset', session);
    const nextGeneration = (latestToken?.generation ?? 0) + 1;

    const rawToken = generateOpaqueToken();
    const digestInfo = computeAccountTokenDigest(
      { secret: rawToken, purpose: 'PasswordReset' },
      { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
    );
    const expiresAt = addMinutes(now, ctx.config.passwordResetTtlMinutes);
    const purgeAt = addDays(expiresAt, 7);

    await createAccountToken(
      {
        userId: user._id,
        purpose: 'PasswordReset',
        targetKey: canonicalEmail,
        tokenDigest: digestInfo.digest,
        keyId: digestInfo.keyId,
        expiresAt,
        purgeAt,
        maxAttempts: 1,
        issuedBy: null,
        generation: nextGeneration,
      },
      session,
    );

    const actionUrl = buildActionUrl(ctx.config.appOrigin, '/reset-password', rawToken);
    const encrypted = encryptAccountMessagePayload(
      {
        recipientEmail: canonicalEmail,
        recipientName: user.name,
        purpose: 'PasswordReset',
        actionUrl,
        expiresAtIso: expiresAt.toISOString(),
      },
      {
        environment: ctx.config.environment,
        encryptionKey: ctx.config.accountMessageEncryptionKey,
      },
    );

    const opKey = `account-msg:password-reset:${user._id.toHexString()}:${nextGeneration}:${digestInfo.digest.slice(0, 12)}`;
    const jobRes = await enqueueOperationJob(
      {
        jobType: 'AccountMessage',
        operationKey: opKey,
        aggregateType: 'User',
        aggregateId: user._id.toHexString(),
        payload: {
          userId: user._id.toHexString(),
          purpose: 'PasswordReset',
          templateKey: 'password_reset',
          encryptedMessageCiphertext: encrypted.ciphertext,
          encryptedMessageKeyId: encrypted.keyId,
        },
      },
      session,
    );

    pendingJob = {
      jobId: jobRes.job._id,
      operationKey: opKey,
      decryptedPayload: {
        recipientEmail: canonicalEmail,
        recipientName: user.name,
        purpose: 'PasswordReset',
        actionUrl,
        expiresAtIso: expiresAt.toISOString(),
      },
    };
  });

  if (pendingJob) {
    await tryDispatchAccountMessageDurable(pendingJob, ctx);
  }

  return { accepted: true };
}

export async function resetPasswordByToken(
  input: ResetPasswordInput,
  ctx: IdentityServiceContext,
): Promise<ResetPasswordResponse> {
  const now = getNow(ctx);
  const digestInfo = computeAccountTokenDigest(
    { secret: input.token, purpose: 'PasswordReset' },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );
  const newPasswordHash = await hashPassword(input.newPassword, ctx.config.bcryptCost);

  await withTransaction(async (session) => {
    const tokenRecord = await findAccountTokenByDigestLean(
      'PasswordReset',
      digestInfo.digest,
      session,
    );
    if (!tokenRecord) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Password reset token is invalid.',
      });
    }

    const consumed = await consumeAccountTokenByDigestAtomic(
      {
        purpose: 'PasswordReset',
        tokenDigest: digestInfo.digest,
        now,
      },
      session,
    );

    if (!consumed) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'TOKEN_EXPIRED_OR_USED',
        message: 'Password reset link has expired or has already been used.',
      });
    }

    const user = await findUserByIdLean(consumed.userId, session);
    if (!user) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Password reset token is invalid.',
      });
    }

    if (user.status === 'Suspended') {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Account has been suspended.',
      });
    }

    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: newPasswordHash,
        },
        $inc: {
          sessionVersion: 1,
          version: 1,
        },
      },
      { session },
    ).exec();

    await revokeAllUserSessionsForUser(user._id, now, session);
    await revokeActiveAccountTokens(user._id, 'PasswordReset', now, session);

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: user._id.toHexString(),
        action: 'user.password.reset',
        entityType: 'User',
        entityId: user._id.toHexString(),
        after: {
          sessionsRevoked: true,
        },
        correlationId: ctx.correlationId,
        operationKey: `password-reset:${consumed._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );
  });

  return { reset: true };
}

export async function verifyCredentialsAndCreateSession(
  input: { email: string; password: string },
  ctx: IdentityServiceContext,
): Promise<VerifiedSessionUser | null> {
  const now = getNow(ctx);
  const canonicalEmail = normalizeEmail(input.email);
  const limiter = getLimiter(ctx);

  enforceRateLimitOrThrow(
    limiter,
    `login:${canonicalEmail}:${ctx.clientIp ?? 'unknown'}`,
    20,
    900,
    now,
    'Too many sign-in attempts. Please wait and try again.',
  );

  const user = await findUserByEmailWithPasswordHash(canonicalEmail);
  const passwordMatches = await verifyPasswordConstantTime(input.password, user?.passwordHash);
  if (!user || !passwordMatches) {
    return null;
  }

  if (user.status === 'Suspended') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account has been suspended.',
    });
  }

  const sessionId = generateSessionId();
  const expiresAt = addSeconds(now, ctx.config.sessionMaxAgeSeconds);
  const purgeAt = addDays(expiresAt, 7);

  await withTransaction(async (session) => {
    await createUserSession(
      {
        userId: user._id,
        sessionId,
        sessionVersion: user.sessionVersion,
        expiresAt,
        purgeAt,
        lastSeenAt: now,
      },
      session,
    );

    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          lastLoginAt: now,
          lastSeenAt: now,
        },
      },
      { session },
    ).exec();
  });

  return {
    userId: user._id.toHexString(),
    sessionId,
    sessionVersion: user.sessionVersion,
    role: user.role,
    status: user.status,
    email: user.email,
    name: user.name,
  };
}

export async function resolveGoogleSignInOrLink(
  input: {
    providerSubject: string;
    email: string;
    emailVerified: boolean;
    name?: string;
    avatarUrl?: string;
    explicitLinkUserId?: string;
  },
  ctx: IdentityServiceContext,
): Promise<GoogleAuthOutcome> {
  if (!input.emailVerified) {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'VERIFICATION_REQUIRED',
      message: 'Google account email must be verified before signing in.',
    });
  }

  const now = getNow(ctx);
  const canonicalEmail = normalizeEmail(input.email);
  const safeAvatarUrl =
    input.avatarUrl && /^https:\/\//i.test(input.avatarUrl) ? input.avatarUrl : undefined;
  const sessionId = generateSessionId();
  const expiresAt = addSeconds(now, ctx.config.sessionMaxAgeSeconds);
  const purgeAt = addDays(expiresAt, 7);

  // Explicit authenticated linking flow
  if (input.explicitLinkUserId) {
    const parsedActorId = ObjectIdSchema.safeParse(input.explicitLinkUserId);
    if (!parsedActorId.success) {
      throw new IdentityDomainError({
        httpStatus: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required to link Google account.',
      });
    }

    let linkedSession: VerifiedSessionUser | undefined;

    await withTransaction(async (session) => {
      const targetUser = await findUserByIdLean(parsedActorId.data, session);
      if (!targetUser) {
        throw new IdentityDomainError({
          httpStatus: 401,
          code: 'UNAUTHENTICATED',
          message: 'Account not found.',
        });
      }
      if (targetUser.status === 'Suspended') {
        throw new IdentityDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'Suspended accounts cannot link external logins.',
        });
      }

      const existingBySubject = await findAccountLinkByProviderSubject(
        'google',
        input.providerSubject,
        session,
      );
      if (existingBySubject && !existingBySubject.userId.equals(targetUser._id)) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'ACCOUNT_CONFLICT',
          message: 'This Google account is already linked to another QuickCart account.',
        });
      }

      const existingByUser = await findAccountLinkByUser(targetUser._id, 'google', session);
      if (existingByUser && existingByUser.providerSubject !== input.providerSubject) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'ACCOUNT_CONFLICT',
          message: 'Another Google account is already linked to your QuickCart profile.',
        });
      }

      if (!existingBySubject) {
        await createAccountLink(
          {
            userId: targetUser._id,
            provider: 'google',
            providerSubject: input.providerSubject,
            linkedAt: now,
          },
          session,
        );
      }

      const emailMatches = targetUser.normalizedEmail === canonicalEmail;
      const shouldActivateCustomer =
        targetUser.role === 'customer' && targetUser.status === 'PendingActivation' && emailMatches;

      await UserModel.updateOne(
        { _id: targetUser._id },
        {
          $set: {
            lastLoginAt: now,
            lastSeenAt: now,
            ...(emailMatches && !targetUser.emailVerifiedAt ? { emailVerifiedAt: now } : {}),
            ...(shouldActivateCustomer
              ? { status: 'Active', activatedAt: targetUser.activatedAt ?? now }
              : {}),
          },
        },
        { session },
      ).exec();

      await createUserSession(
        {
          userId: targetUser._id,
          sessionId,
          sessionVersion: targetUser.sessionVersion,
          expiresAt,
          purgeAt,
          lastSeenAt: now,
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: targetUser._id.toHexString(),
          action: 'user.oauth.google_linked',
          entityType: 'User',
          entityId: targetUser._id.toHexString(),
          after: { provider: 'google' },
          correlationId: ctx.correlationId,
          operationKey: `oauth-link:${targetUser._id.toHexString()}:google:${now.getTime()}`,
          occurredAt: now,
        },
        session,
      );

      linkedSession = {
        userId: targetUser._id.toHexString(),
        sessionId,
        sessionVersion: targetUser.sessionVersion,
        role: targetUser.role,
        status: shouldActivateCustomer ? 'Active' : targetUser.status,
        email: targetUser.email,
        name: targetUser.name,
      };
    });

    if (!linkedSession) {
      throw new Error('Failed to create linked Google session');
    }
    return {
      ok: true,
      session: linkedSession,
      linkedNewAccount: true,
    };
  }

  let outcomeSession: VerifiedSessionUser | undefined;
  let createdNewUser = false;

  try {
    await withTransaction(async (session) => {
      const existingLink = await findAccountLinkByProviderSubject(
        'google',
        input.providerSubject,
        session,
      );

      if (existingLink) {
        const linkedUser = await findUserByIdLean(existingLink.userId, session);
        if (!linkedUser) {
          throw new IdentityDomainError({
            httpStatus: 403,
            code: 'ACCOUNT_CONFLICT',
            message: 'Linked account record is unavailable.',
          });
        }
        if (linkedUser.status === 'Suspended') {
          throw new IdentityDomainError({
            httpStatus: 403,
            code: 'ACCOUNT_SUSPENDED',
            message: 'This account has been suspended.',
          });
        }

        await createUserSession(
          {
            userId: linkedUser._id,
            sessionId,
            sessionVersion: linkedUser.sessionVersion,
            expiresAt,
            purgeAt,
            lastSeenAt: now,
          },
          session,
        );
        await UserModel.updateOne(
          { _id: linkedUser._id },
          { $set: { lastLoginAt: now, lastSeenAt: now } },
          { session },
        ).exec();

        outcomeSession = {
          userId: linkedUser._id.toHexString(),
          sessionId,
          sessionVersion: linkedUser.sessionVersion,
          role: linkedUser.role,
          status: linkedUser.status,
          email: linkedUser.email,
          name: linkedUser.name,
        };
        return;
      }

      // Security invariant: never silently merge unlinked password/staff account by email!
      const existingUserByEmail = await findUserByNormalizedEmailLean(canonicalEmail, session);
      if (existingUserByEmail) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'OAUTH_LINK_REQUIRED',
          message:
            'An account with this email already exists. Sign in with your password first, then link Google in Account settings.',
        });
      }

      const displayName =
        input.name && input.name.trim().length >= 2
          ? input.name.trim().slice(0, 80)
          : canonicalEmail.split('@')[0]?.slice(0, 80) || 'QuickCart Customer';

      const newUser = await createUserDocument(
        {
          name: displayName,
          email: canonicalEmail,
          normalizedEmail: canonicalEmail,
          role: 'customer',
          status: 'Active',
          emailVerifiedAt: now,
          phoneVerifiedAt: null,
          ...(safeAvatarUrl ? { avatarUrl: safeAvatarUrl } : {}),
          sessionVersion: 0,
          version: 0,
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          createdBy: null,
          suspendedBy: null,
          suspendedAt: null,
          suspensionReason: null,
          activatedAt: now,
          lastLoginAt: now,
          lastSeenAt: now,
        },
        session,
      );

      await createAccountLink(
        {
          userId: newUser._id,
          provider: 'google',
          providerSubject: input.providerSubject,
          linkedAt: now,
        },
        session,
      );

      await createUserSession(
        {
          userId: newUser._id,
          sessionId,
          sessionVersion: newUser.sessionVersion,
          expiresAt,
          purgeAt,
          lastSeenAt: now,
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'System',
          actorId: null,
          action: 'user.google.provisioned',
          entityType: 'User',
          entityId: newUser._id.toHexString(),
          after: { role: 'customer', status: 'Active', provider: 'google' },
          correlationId: ctx.correlationId,
          operationKey: `google-provision:${newUser._id.toHexString()}`,
          occurredAt: now,
        },
        session,
      );

      createdNewUser = true;
      outcomeSession = {
        userId: newUser._id.toHexString(),
        sessionId,
        sessionVersion: newUser.sessionVersion,
        role: newUser.role,
        status: newUser.status,
        email: newUser.email,
        name: newUser.name,
      };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'ACCOUNT_CONFLICT',
        message: 'Concurrent Google sign-in conflict detected. Please retry.',
      });
    }
    throw error;
  }

  if (!outcomeSession) {
    throw new Error('Failed to resolve Google authentication outcome');
  }

  return {
    ok: true,
    session: outcomeSession,
    createdNewUser,
  };
}

export async function revokeSessionOnSignOut(sessionId: string): Promise<void> {
  if (!sessionId || sessionId.trim().length < 16) {
    return;
  }
  await revokeUserSessionById(sessionId, new Date());
}

export async function validateActiveSessionFromDb(
  token: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
  },
  options: {
    allowedRoles?: readonly UserRole[];
    allowPendingActivation?: boolean;
    now?: Date;
  } = {},
): Promise<VerifiedSessionUser> {
  const now = options.now ?? new Date();
  const parsedId = ObjectIdSchema.safeParse(token.userId);
  if (!parsedId.success || !token.sessionId) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const [user, userSession] = await Promise.all([
    findUserByIdLean(parsedId.data),
    findUserSessionBySessionIdLean(token.sessionId),
  ]);

  if (!user) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  if (user.status === 'Suspended') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }

  if (
    !userSession ||
    !userSession.userId.equals(user._id) ||
    userSession.revokedAt !== null ||
    userSession.expiresAt.getTime() <= now.getTime() ||
    userSession.sessionVersion !== user.sessionVersion ||
    token.sessionVersion !== user.sessionVersion
  ) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'SESSION_REVOKED',
      message: 'Your session has been revoked or expired. Please sign in again.',
    });
  }

  if (!options.allowPendingActivation && user.status !== 'Active') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message:
        'Account activation and verification must be completed before accessing this action.',
    });
  }

  if (options.allowedRoles && !options.allowedRoles.includes(user.role)) {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You do not have permission to access this resource.',
    });
  }

  // Keep heartbeat fresh opportunistically for active sessions without excess write churn.
  if (!user.lastSeenAt || now.getTime() - user.lastSeenAt.getTime() >= 15_000) {
    await UserModel.updateOne({ _id: user._id }, { $set: { lastSeenAt: now } }).exec();
  }

  return {
    userId: user._id.toHexString(),
    sessionId: userSession.sessionId,
    sessionVersion: user.sessionVersion,
    role: user.role,
    status: user.status,
    email: user.email,
    name: user.name,
  };
}

export async function getOwnProfile(userId: string): Promise<UserSelf> {
  const user = await findUserByIdWithPasswordHash(userId);
  if (!user) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (user.status === 'Suspended') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }

  const googleLink = await findAccountLinkByUser(user._id, 'google');
  return toUserSelfDto(user, {
    googleLinked: Boolean(googleLink),
    hasPassword: Boolean(user.passwordHash),
  });
}

export async function updateOwnProfile(
  userId: string,
  input: UpdateMeInput,
  ctx: IdentityServiceContext,
): Promise<UserSelf> {
  const now = getNow(ctx);
  let updatedRecord: UserRecord | undefined;
  let hasPassword = false;
  let googleLinked = false;

  try {
    await withTransaction(async (session) => {
      const user = await findUserByIdWithPasswordHash(userId, session);
      if (!user) {
        throw new IdentityDomainError({
          httpStatus: 401,
          code: 'UNAUTHENTICATED',
          message: 'Authentication is required.',
        });
      }
      if (user.status === 'Suspended') {
        throw new IdentityDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'Account has been suspended.',
        });
      }
      if (user.version !== input.expectedVersion) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Your profile was modified in another request. Refresh and try again.',
        });
      }

      hasPassword = Boolean(user.passwordHash);
      const link = await findAccountLinkByUser(user._id, 'google', session);
      googleLinked = Boolean(link);

      const setFields: Record<string, unknown> = {};
      const unsetFields: Record<string, ''> = {};
      let bumpSessionVersion = false;
      let publicIdToCleanup: string | undefined;

      if (input.name !== undefined) {
        setFields.name = input.name.trim();
      }

      if (typeof input.avatarUploadRef === 'string') {
        const hmacKey = ctx.config.accountTokenHmacKey;
        if (!hmacKey) {
          throw new IdentityDomainError({
            httpStatus: 500,
            code: 'INTERNAL_ERROR',
            message: 'Media verification key is not configured on the server.',
          });
        }
        const verifiedAvatar = verifySignedUploadRef(input.avatarUploadRef, {
          expectedActorId: user._id.toHexString(),
          expectedPurpose: 'avatar',
          hmacKey,
          now,
        });
        setFields.avatarUrl = verifiedAvatar.imageUrl;
        setFields.avatarPublicId = verifiedAvatar.imagePublicId;
        if (user.avatarPublicId && user.avatarPublicId !== verifiedAvatar.imagePublicId) {
          publicIdToCleanup = user.avatarPublicId;
        }
      } else if (input.avatarUploadRef === null) {
        unsetFields.avatarUrl = '';
        unsetFields.avatarPublicId = '';
        if (user.avatarPublicId) {
          publicIdToCleanup = user.avatarPublicId;
        }
      }

      if (input.email !== undefined) {
        const nextCanonicalEmail = normalizeEmail(input.email);
        if (nextCanonicalEmail !== user.normalizedEmail) {
          const emailTaken = await findUserByNormalizedEmailLean(nextCanonicalEmail, session);
          if (emailTaken && !emailTaken._id.equals(user._id)) {
            throw new IdentityDomainError({
              httpStatus: 409,
              code: 'EMAIL_EXISTS',
              message: 'That email address is already registered to another account.',
            });
          }
          setFields.email = input.email.trim();
          setFields.normalizedEmail = nextCanonicalEmail;
          setFields.emailVerifiedAt = null;
          bumpSessionVersion = true;
          await revokeActiveAccountTokens(user._id, 'EmailVerify', now, session);
        }
      }

      if (input.phone !== undefined) {
        if (input.phone === null) {
          if (user.phone !== undefined) {
            unsetFields.phone = '';
            setFields.phoneVerifiedAt = null;
            if (user.role === 'delivery') {
              setFields.isAvailable = false;
            }
            await revokeActiveAccountTokens(user._id, 'PhoneVerify', now, session);
          }
        } else if (input.phone !== user.phone) {
          setFields.phone = input.phone;
          setFields.phoneVerifiedAt = null;
          if (user.role === 'delivery') {
            setFields.isAvailable = false;
          }
          await revokeActiveAccountTokens(user._id, 'PhoneVerify', now, session);
        }
      }

      if (input.defaultDeliveryAddress !== undefined) {
        if (input.defaultDeliveryAddress === null) {
          setFields.defaultDeliveryAddress = null;
        } else {
          setFields.defaultDeliveryAddress = {
            line1: input.defaultDeliveryAddress.line1,
            ...(input.defaultDeliveryAddress.line2
              ? { line2: input.defaultDeliveryAddress.line2 }
              : {}),
            ...(input.defaultDeliveryAddress.landmark
              ? { landmark: input.defaultDeliveryAddress.landmark }
              : {}),
            city: input.defaultDeliveryAddress.city,
            state: input.defaultDeliveryAddress.state,
            postalCode: input.defaultDeliveryAddress.postalCode,
            ...(input.defaultDeliveryAddress.deliveryInstructions
              ? { deliveryInstructions: input.defaultDeliveryAddress.deliveryInstructions }
              : {}),
          };
        }
      }

      if (input.defaultDeliveryLocation !== undefined) {
        if (input.defaultDeliveryLocation === null) {
          setFields.defaultDeliveryLocation = null;
        } else {
          setFields.defaultDeliveryLocation = {
            type: 'Point',
            coordinates: [
              input.defaultDeliveryLocation.coordinates[0],
              input.defaultDeliveryLocation.coordinates[1],
            ],
          };
        }
      }

      const updateDoc: Record<string, unknown> = {
        $inc: {
          version: 1,
          ...(bumpSessionVersion ? { sessionVersion: 1 } : {}),
        },
      };
      if (Object.keys(setFields).length > 0) {
        updateDoc.$set = setFields;
      }
      if (Object.keys(unsetFields).length > 0) {
        updateDoc.$unset = unsetFields;
      }

      const updated = await UserModel.findOneAndUpdate(
        { _id: user._id, version: input.expectedVersion },
        updateDoc,
        { session, returnDocument: 'after' },
      )
        .lean<UserRecord>()
        .exec();

      if (!updated) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Your profile was modified concurrently. Refresh and retry.',
        });
      }

      if (bumpSessionVersion) {
        await revokeAllUserSessionsForUser(user._id, now, session);
      }

      if (publicIdToCleanup) {
        await enqueueMediaCleanupForReplacedAsset(
          {
            publicId: publicIdToCleanup,
            sourceEntityType: 'User',
            sourceEntityId: user._id.toHexString(),
            correlationId: ctx.correlationId,
            nextAttemptAt: now,
          },
          session,
        );
      }

      const emailChanged = typeof setFields.normalizedEmail === 'string';
      const phoneChanged = setFields.phone !== undefined || unsetFields.phone !== undefined;
      const avatarChanged =
        setFields.avatarPublicId !== undefined || unsetFields.avatarPublicId !== undefined;

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: user._id.toHexString(),
          action: 'user.profile.updated',
          entityType: 'User',
          entityId: user._id.toHexString(),
          before: {
            hasPhone: Boolean(user.phone),
            hasAvatar: Boolean(user.avatarPublicId),
            emailVerified: Boolean(user.emailVerifiedAt),
            phoneVerified: Boolean(user.phoneVerifiedAt),
            isAvailable: Boolean(user.isAvailable),
            version: user.version,
          },
          after: {
            emailChanged,
            phoneChanged,
            avatarChanged,
            hasPhone: Boolean(updated.phone),
            hasAvatar: Boolean(updated.avatarPublicId),
            emailVerified: Boolean(updated.emailVerifiedAt),
            phoneVerified: Boolean(updated.phoneVerifiedAt),
            isAvailable: Boolean(updated.isAvailable),
            version: updated.version,
          },
          reason:
            emailChanged || phoneChanged ? 'Profile contact settings updated' : 'Profile updated',
          correlationId: ctx.correlationId,
          operationKey: `user-profile:${user._id.toHexString()}:v${updated.version}`,
          occurredAt: now,
        },
        session,
      );

      updatedRecord = updated;
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'EMAIL_EXISTS',
        message: 'That email address is already registered to another account.',
      });
    }
    throw error;
  }

  if (!updatedRecord) {
    throw new Error('Failed to update profile');
  }

  return toUserSelfDto(updatedRecord, { googleLinked, hasPassword });
}

export async function sendPhoneVerificationCode(
  userId: string,
  ctx: IdentityServiceContext,
): Promise<PhoneCodeResponse> {
  const now = getNow(ctx);
  const limiter = getLimiter(ctx);

  enforceRateLimitOrThrow(
    limiter,
    `phone-code:user:${userId}`,
    5,
    3600,
    now,
    'Too many phone verification code requests. Please try again later.',
  );

  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  await withTransaction(async (session) => {
    const user = await findUserByIdLean(userId, session);
    if (!user) {
      throw new IdentityDomainError({
        httpStatus: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication is required.',
      });
    }
    if (user.status === 'Suspended') {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Account has been suspended.',
      });
    }
    if (!user.phone) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'PHONE_REQUIRED',
        message: 'Save a phone number on your profile before requesting a verification code.',
      });
    }

    const latestToken = await getLatestAccountTokenForUser(user._id, 'PhoneVerify', session);
    if (
      latestToken &&
      latestToken.createdAt.getTime() + ctx.config.otpResendCooldownSeconds * 1000 > now.getTime()
    ) {
      const retryAfterSeconds = Math.ceil(
        (latestToken.createdAt.getTime() +
          ctx.config.otpResendCooldownSeconds * 1000 -
          now.getTime()) /
          1000,
      );
      throw new IdentityDomainError({
        httpStatus: 429,
        code: 'RATE_LIMITED',
        message: 'Please wait before requesting another verification code.',
        retryAfterSeconds: Math.max(1, retryAfterSeconds),
      });
    }

    await revokeActiveAccountTokens(user._id, 'PhoneVerify', now, session);
    const nextGeneration = (latestToken?.generation ?? 0) + 1;
    const otpCode = generateNumericOtp();
    const digestInfo = computeAccountTokenDigest(
      {
        secret: otpCode,
        purpose: 'PhoneVerify',
        userId: user._id.toHexString(),
        targetKey: user.phone,
      },
      { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
    );

    const expiresAt = addMinutes(now, ctx.config.otpTtlMinutes);
    const purgeAt = addDays(expiresAt, 7);

    await createAccountToken(
      {
        userId: user._id,
        purpose: 'PhoneVerify',
        targetKey: user.phone,
        tokenDigest: digestInfo.digest,
        keyId: digestInfo.keyId,
        expiresAt,
        purgeAt,
        maxAttempts: ctx.config.otpMaxAttempts,
        issuedBy: null,
        generation: nextGeneration,
      },
      session,
    );

    const encrypted = encryptAccountMessagePayload(
      {
        recipientPhone: user.phone,
        recipientName: user.name,
        purpose: 'PhoneVerify',
        otpCode,
        expiresAtIso: expiresAt.toISOString(),
      },
      {
        environment: ctx.config.environment,
        encryptionKey: ctx.config.accountMessageEncryptionKey,
      },
    );

    const opKey = `account-msg:phone-verify:${user._id.toHexString()}:${nextGeneration}:${digestInfo.digest.slice(0, 12)}`;
    const jobRes = await enqueueOperationJob(
      {
        jobType: 'AccountMessage',
        operationKey: opKey,
        aggregateType: 'User',
        aggregateId: user._id.toHexString(),
        payload: {
          userId: user._id.toHexString(),
          purpose: 'PhoneVerify',
          templateKey: 'phone_verify_otp',
          encryptedMessageCiphertext: encrypted.ciphertext,
          encryptedMessageKeyId: encrypted.keyId,
        },
      },
      session,
    );

    pendingJob = {
      jobId: jobRes.job._id,
      operationKey: opKey,
      decryptedPayload: {
        recipientPhone: user.phone,
        recipientName: user.name,
        purpose: 'PhoneVerify',
        otpCode,
        expiresAtIso: expiresAt.toISOString(),
      },
    };
  });

  if (pendingJob) {
    await tryDispatchAccountMessageDurable(pendingJob, ctx);
  }

  return {
    accepted: true,
    retryAfterSeconds: ctx.config.otpResendCooldownSeconds,
  };
}

export async function verifyPhoneCode(
  userId: string,
  input: VerifyPhoneInput,
  ctx: IdentityServiceContext,
): Promise<VerifyPhoneResponse> {
  const now = getNow(ctx);
  const limiter = getLimiter(ctx);

  enforceRateLimitOrThrow(
    limiter,
    `verify-phone:user:${userId}`,
    15,
    900,
    now,
    'Too many verification attempts. Request a new code later.',
  );

  const userSnapshot = await findUserByIdWithPasswordHash(userId);
  if (!userSnapshot) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (userSnapshot.status === 'Suspended') {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (!userSnapshot.phone) {
    throw new IdentityDomainError({
      httpStatus: 400,
      code: 'PHONE_REQUIRED',
      message: 'Save a phone number on your profile before verifying it.',
    });
  }

  const activePhone = userSnapshot.phone;
  const latestActiveToken = await AccountTokenModel.findOne({
    userId: userSnapshot._id,
    purpose: 'PhoneVerify',
    targetKey: activePhone,
    consumedAt: null,
    revokedAt: null,
  })
    .sort({ createdAt: -1, _id: -1 })
    .lean()
    .exec();

  if (!latestActiveToken || latestActiveToken.expiresAt.getTime() <= now.getTime()) {
    throw new IdentityDomainError({
      httpStatus: 409,
      code: 'CODE_EXPIRED',
      message: 'Verification code is expired or missing. Request a new code.',
    });
  }

  if (latestActiveToken.attemptCount >= latestActiveToken.maxAttempts) {
    throw new IdentityDomainError({
      httpStatus: 429,
      code: 'ATTEMPTS_LIMITED',
      message: 'Maximum failed verification attempts reached. Request a new code.',
    });
  }

  const digestInfo = computeAccountTokenDigest(
    {
      secret: input.code,
      purpose: 'PhoneVerify',
      userId: userSnapshot._id.toHexString(),
      targetKey: activePhone,
    },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );

  let verified = false;

  await withTransaction(async (session) => {
    const freshUser = await findUserByIdWithPasswordHash(userSnapshot._id, session);
    if (!freshUser || freshUser.status === 'Suspended' || freshUser.phone !== activePhone) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'CODE_EXPIRED',
        message: 'Phone number changed or account unavailable. Request a new code.',
      });
    }

    const consumed = await consumeAccountTokenByDigestAtomic(
      {
        purpose: 'PhoneVerify',
        tokenDigest: digestInfo.digest,
        now,
        userId: freshUser._id,
        targetKey: activePhone,
      },
      session,
    );

    if (!consumed) {
      return;
    }

    const shouldActivateStaff =
      freshUser.role !== 'customer' &&
      freshUser.status === 'PendingActivation' &&
      Boolean(freshUser.emailVerifiedAt && freshUser.passwordHash);

    await UserModel.updateOne(
      { _id: freshUser._id },
      {
        $set: {
          phoneVerifiedAt: now,
          ...(shouldActivateStaff
            ? { status: 'Active', activatedAt: freshUser.activatedAt ?? now }
            : {}),
        },
        $inc: { version: 1 },
      },
      { session },
    ).exec();

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: freshUser._id.toHexString(),
        action: 'user.phone.verified',
        entityType: 'User',
        entityId: freshUser._id.toHexString(),
        after: {
          status: shouldActivateStaff ? 'Active' : freshUser.status,
        },
        correlationId: ctx.correlationId,
        operationKey: `phone-verify:${consumed._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );

    verified = true;
  });

  if (!verified) {
    // DSS §23: Commit failed-attempt increment separately from failed verification.
    const updatedToken = await incrementFailedPhoneOtpAttemptAtomic({
      userId: userSnapshot._id,
      targetKey: activePhone,
      now,
    });

    if (!updatedToken || updatedToken.attemptCount >= updatedToken.maxAttempts) {
      throw new IdentityDomainError({
        httpStatus: 429,
        code: 'ATTEMPTS_LIMITED',
        message: 'Maximum verification attempts exceeded. Request a new code.',
      });
    }

    throw new IdentityDomainError({
      httpStatus: 400,
      code: 'CODE_INVALID',
      message: 'Incorrect verification code. Please check and try again.',
    });
  }

  return {
    phoneVerifiedAt: now.toISOString(),
  };
}

export async function inviteStaff(
  actorId: string,
  input: StaffInviteInput,
  idempotencyKey: string,
  ctx: IdentityServiceContext,
): Promise<{ replayed: boolean; data: StaffInviteResponse }> {
  const trimmedKey = idempotencyKey.trim();
  if (trimmedKey.length < 4 || trimmedKey.length > 128) {
    throw new IdentityDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'A valid Idempotency-Key header is required.',
    });
  }

  const now = getNow(ctx);
  const canonicalEmail = normalizeEmail(input.email);
  const requestHash = await computePayloadHash({
    email: canonicalEmail,
    role: input.role,
    name: input.name?.trim() ?? null,
    phone: input.phone ?? null,
  });
  const operationKey = `admin-staff-invite:${actorId}:${trimmedKey}`;

  const existingAudit = await findAuditLogByOperationKey(operationKey);
  if (existingAudit) {
    const afterRecord = existingAudit.after as
      | {
          requestHash?: string;
          userId?: string;
          status?: UserStatus;
          inviteExpiresAt?: string;
        }
      | undefined;
    if (!afterRecord || afterRecord.requestHash !== requestHash) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency-Key was already used with a different staff invitation payload.',
      });
    }
    if (afterRecord.userId && afterRecord.status && afterRecord.inviteExpiresAt) {
      return {
        replayed: true,
        data: {
          userId: afterRecord.userId,
          status: afterRecord.status,
          inviteExpiresAt: afterRecord.inviteExpiresAt,
        },
      };
    }
  }

  const rawToken = generateOpaqueToken();
  const digestInfo = computeAccountTokenDigest(
    { secret: rawToken, purpose: 'StaffInvite' },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );
  const inviteExpiresAt = addHours(now, ctx.config.staffInviteTtlHours);
  const purgeAt = addDays(inviteExpiresAt, 14);
  const derivedName =
    input.name && input.name.trim().length >= 2
      ? input.name.trim()
      : `${canonicalEmail.split('@')[0] ?? 'Staff'}`.slice(0, 80).padEnd(2, 'x');

  let result: StaffInviteResponse | undefined;
  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  try {
    await withTransaction(async (session) => {
      const replayCheck = await findAuditLogByOperationKey(operationKey, session);
      if (replayCheck) {
        const afterRecord = replayCheck.after as
          | {
              requestHash?: string;
              userId?: string;
              status?: UserStatus;
              inviteExpiresAt?: string;
            }
          | undefined;
        if (!afterRecord || afterRecord.requestHash !== requestHash) {
          throw new IdentityDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'Idempotency-Key was already used with a different staff invitation payload.',
          });
        }
        if (afterRecord.userId && afterRecord.status && afterRecord.inviteExpiresAt) {
          result = {
            userId: afterRecord.userId,
            status: afterRecord.status,
            inviteExpiresAt: afterRecord.inviteExpiresAt,
          };
          return;
        }
      }

      const actor = await assertActiveAdminActor(actorId, session);
      const existingEmailUser = await findUserByNormalizedEmailLean(canonicalEmail, session);
      if (existingEmailUser) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'EMAIL_EXISTS',
          message: 'An account with this email already exists.',
        });
      }

      const newUser = await createUserDocument(
        {
          name: derivedName,
          email: input.email.trim(),
          normalizedEmail: canonicalEmail,
          role: input.role,
          status: 'PendingActivation',
          emailVerifiedAt: null,
          ...(input.phone ? { phone: input.phone } : {}),
          phoneVerifiedAt: null,
          sessionVersion: 0,
          version: 0,
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          createdBy: actor._id,
          suspendedBy: null,
          suspendedAt: null,
          suspensionReason: null,
          activatedAt: null,
          lastLoginAt: null,
          lastSeenAt: null,
        },
        session,
      );

      await createAccountToken(
        {
          userId: newUser._id,
          purpose: 'StaffInvite',
          targetKey: canonicalEmail,
          invitedRole: input.role,
          tokenDigest: digestInfo.digest,
          keyId: digestInfo.keyId,
          expiresAt: inviteExpiresAt,
          purgeAt,
          maxAttempts: 1,
          issuedBy: actor._id,
          generation: 1,
        },
        session,
      );

      const actionUrl = buildActionUrl(ctx.config.appOrigin, '/staff/activate', rawToken);
      const encrypted = encryptAccountMessagePayload(
        {
          recipientEmail: canonicalEmail,
          recipientName: derivedName,
          purpose: 'StaffInvite',
          actionUrl,
          invitedRole: input.role,
          expiresAtIso: inviteExpiresAt.toISOString(),
        },
        {
          environment: ctx.config.environment,
          encryptionKey: ctx.config.accountMessageEncryptionKey,
        },
      );

      const msgOpKey = `account-msg:staff-invite:${newUser._id.toHexString()}:1:${digestInfo.digest.slice(0, 12)}`;
      const jobRes = await enqueueOperationJob(
        {
          jobType: 'AccountMessage',
          operationKey: msgOpKey,
          aggregateType: 'User',
          aggregateId: newUser._id.toHexString(),
          payload: {
            userId: newUser._id.toHexString(),
            purpose: 'StaffInvite',
            templateKey: 'staff_invite',
            encryptedMessageCiphertext: encrypted.ciphertext,
            encryptedMessageKeyId: encrypted.keyId,
          },
        },
        session,
      );

      const invitePayload: StaffInviteResponse = {
        userId: newUser._id.toHexString(),
        status: newUser.status,
        inviteExpiresAt: inviteExpiresAt.toISOString(),
      };

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: actor._id.toHexString(),
          action: 'staff.invited',
          entityType: 'User',
          entityId: newUser._id.toHexString(),
          after: {
            userId: invitePayload.userId,
            role: input.role,
            status: invitePayload.status,
            inviteExpiresAt: invitePayload.inviteExpiresAt,
            requestHash,
          },
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      result = invitePayload;
      pendingJob = {
        jobId: jobRes.job._id,
        operationKey: msgOpKey,
        decryptedPayload: {
          recipientEmail: canonicalEmail,
          recipientName: derivedName,
          purpose: 'StaffInvite',
          actionUrl,
          invitedRole: input.role,
          expiresAtIso: inviteExpiresAt.toISOString(),
        },
      };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'EMAIL_EXISTS',
        message: 'An account with this email already exists.',
      });
    }
    throw error;
  }

  if (!result) {
    throw new Error('Staff invite failed to produce outcome');
  }

  if (pendingJob) {
    await tryDispatchAccountMessageDurable(pendingJob, ctx);
    return { replayed: false, data: result };
  }

  return { replayed: true, data: result };
}

export async function resendStaffInvite(
  actorId: string,
  targetUserId: string,
  input: ResendStaffInviteInput,
  ctx: IdentityServiceContext,
): Promise<ResendStaffInviteResponse> {
  const parsedTargetId = ObjectIdSchema.safeParse(targetUserId);
  if (!parsedTargetId.success) {
    throw new IdentityDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'User not found.',
    });
  }

  const now = getNow(ctx);
  const limiter = getLimiter(ctx);
  enforceRateLimitOrThrow(
    limiter,
    `resend-invite:target:${parsedTargetId.data}`,
    5,
    3600,
    now,
    'Too many invitation resend attempts for this staff user.',
  );

  const inviteExpiresAt = addHours(now, ctx.config.staffInviteTtlHours);
  const purgeAt = addDays(inviteExpiresAt, 14);
  let pendingJob:
    | {
        jobId: Types.ObjectId;
        operationKey: string;
        decryptedPayload: AccountMessageDecryptedPayload;
      }
    | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminActor(actorId, session);
    const target = await findUserByIdLean(parsedTargetId.data, session);
    if (!target) {
      throw new IdentityDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Staff user not found.',
      });
    }

    if (
      (target.role !== 'admin' && target.role !== 'delivery') ||
      target.status !== 'PendingActivation'
    ) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'NOT_PENDING_ACTIVATION',
        message: 'Only pending-activation staff accounts can receive a fresh invite.',
      });
    }

    if (target.version !== input.expectedVersion) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'User record has changed. Refresh user details before resending invite.',
      });
    }

    const latestInvite = await getLatestAccountTokenForUser(target._id, 'StaffInvite', session);
    if (
      latestInvite &&
      latestInvite.createdAt.getTime() + ctx.config.otpResendCooldownSeconds * 1000 > now.getTime()
    ) {
      const retryAfterSeconds = Math.ceil(
        (latestInvite.createdAt.getTime() +
          ctx.config.otpResendCooldownSeconds * 1000 -
          now.getTime()) /
          1000,
      );
      throw new IdentityDomainError({
        httpStatus: 429,
        code: 'RATE_LIMITED',
        message: 'Staff invitation was sent recently. Please wait before resending.',
        retryAfterSeconds: Math.max(1, retryAfterSeconds),
      });
    }

    await revokeActiveAccountTokens(target._id, 'StaffInvite', now, session);
    const nextGeneration = (latestInvite?.generation ?? 0) + 1;
    const rawToken = generateOpaqueToken();
    const digestInfo = computeAccountTokenDigest(
      { secret: rawToken, purpose: 'StaffInvite' },
      { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
    );

    await createAccountToken(
      {
        userId: target._id,
        purpose: 'StaffInvite',
        targetKey: target.normalizedEmail,
        invitedRole: target.role,
        tokenDigest: digestInfo.digest,
        keyId: digestInfo.keyId,
        expiresAt: inviteExpiresAt,
        purgeAt,
        maxAttempts: 1,
        issuedBy: actor._id,
        generation: nextGeneration,
      },
      session,
    );

    const updatedTarget = await UserModel.findOneAndUpdate(
      { _id: target._id, version: input.expectedVersion },
      { $inc: { version: 1 } },
      { session, returnDocument: 'after' },
    ).exec();

    if (!updatedTarget) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'User record changed concurrently. Refresh and retry.',
      });
    }

    const actionUrl = buildActionUrl(ctx.config.appOrigin, '/staff/activate', rawToken);
    const encrypted = encryptAccountMessagePayload(
      {
        recipientEmail: target.normalizedEmail,
        recipientName: target.name,
        purpose: 'StaffInvite',
        actionUrl,
        invitedRole: target.role,
        expiresAtIso: inviteExpiresAt.toISOString(),
      },
      {
        environment: ctx.config.environment,
        encryptionKey: ctx.config.accountMessageEncryptionKey,
      },
    );

    const msgOpKey = `account-msg:staff-invite:${target._id.toHexString()}:${nextGeneration}:${digestInfo.digest.slice(0, 12)}`;
    const jobRes = await enqueueOperationJob(
      {
        jobType: 'AccountMessage',
        operationKey: msgOpKey,
        aggregateType: 'User',
        aggregateId: target._id.toHexString(),
        payload: {
          userId: target._id.toHexString(),
          purpose: 'StaffInvite',
          templateKey: 'staff_invite',
          encryptedMessageCiphertext: encrypted.ciphertext,
          encryptedMessageKeyId: encrypted.keyId,
        },
      },
      session,
    );

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action: 'staff.invite.resent',
        entityType: 'User',
        entityId: target._id.toHexString(),
        after: {
          generation: nextGeneration,
          inviteExpiresAt: inviteExpiresAt.toISOString(),
        },
        correlationId: ctx.correlationId,
        operationKey: `staff-invite-resend:${target._id.toHexString()}:${nextGeneration}`,
        occurredAt: now,
      },
      session,
    );

    pendingJob = {
      jobId: jobRes.job._id,
      operationKey: msgOpKey,
      decryptedPayload: {
        recipientEmail: target.normalizedEmail,
        recipientName: target.name,
        purpose: 'StaffInvite',
        actionUrl,
        invitedRole: target.role,
        expiresAtIso: inviteExpiresAt.toISOString(),
      },
    };
  });

  if (pendingJob) {
    await tryDispatchAccountMessageDurable(pendingJob, ctx);
  }

  return {
    accepted: true,
    inviteExpiresAt: inviteExpiresAt.toISOString(),
  };
}

export async function activateStaffByInvite(
  input: StaffActivateInput,
  ctx: IdentityServiceContext,
): Promise<StaffActivateResponse> {
  const now = getNow(ctx);
  const digestInfo = computeAccountTokenDigest(
    { secret: input.token, purpose: 'StaffInvite' },
    { environment: ctx.config.environment, hmacKey: ctx.config.accountTokenHmacKey },
  );
  const passwordHash = await hashPassword(input.password, ctx.config.bcryptCost);

  await withTransaction(async (session) => {
    const tokenRecord = await findAccountTokenByDigestLean(
      'StaffInvite',
      digestInfo.digest,
      session,
    );
    if (!tokenRecord) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Staff invitation link is invalid.',
      });
    }

    const consumed = await consumeAccountTokenByDigestAtomic(
      {
        purpose: 'StaffInvite',
        tokenDigest: digestInfo.digest,
        now,
      },
      session,
    );

    if (!consumed) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'INVITE_EXPIRED_OR_USED',
        message: 'This invitation link has expired, was revoked, or was already used.',
      });
    }

    const user = await findUserByIdLean(consumed.userId, session);
    if (!user) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'TOKEN_INVALID',
        message: 'Staff invitation link is invalid.',
      });
    }

    if (user.status === 'Suspended') {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Invited account has been suspended.',
      });
    }

    if (
      user.status !== 'PendingActivation' ||
      user.activatedAt !== null ||
      user.role !== consumed.invitedRole ||
      (consumed.targetKey && user.normalizedEmail !== consumed.targetKey)
    ) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'ACCOUNT_CONFLICT',
        message: 'Account state conflicts with this staff invitation.',
      });
    }

    await UserModel.updateOne(
      { _id: user._id, status: 'PendingActivation' },
      {
        $set: {
          name: input.name.trim(),
          passwordHash,
          phone: input.phone,
          phoneVerifiedAt: null,
          emailVerifiedAt: user.emailVerifiedAt ?? now,
        },
        $inc: { version: 1 },
      },
      { session },
    ).exec();

    await revokeActiveAccountTokens(user._id, 'StaffInvite', now, session);

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: user._id.toHexString(),
        action: 'staff.activated.credentials_set',
        entityType: 'User',
        entityId: user._id.toHexString(),
        after: {
          role: user.role,
          status: 'PendingActivation',
          phoneVerificationRequired: true,
        },
        correlationId: ctx.correlationId,
        operationKey: `staff-activate:${consumed._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );
  });

  return {
    status: 'PendingActivation',
    verificationRequired: true,
  };
}

export async function listAdminUsers(
  actorId: string,
  rawQuery: AdminUsersListQuery,
  ctx: IdentityServiceContext,
): Promise<{ items: UserAdmin[]; meta: PaginationMeta }> {
  await assertActiveAdminActor(actorId);
  const parsedQuery = AdminUsersListQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    throw new IdentityDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'User list filter parameters are invalid.',
    });
  }

  const query = parsedQuery.data;
  const filterDigest = computeAdminFilterDigest({
    role: query.role,
    status: query.status,
    q: query.q,
  });

  let decodedCursor: { createdAt: Date; id: Types.ObjectId } | undefined;
  if (query.cursor) {
    const parsedCursor = decodeAdminUsersCursor(query.cursor, filterDigest);
    if (!parsedCursor) {
      throw new IdentityDomainError({
        httpStatus: 400,
        code: 'CURSOR_INVALID',
        message: 'Pagination cursor is invalid or does not match active filters.',
      });
    }
    decodedCursor = {
      createdAt: parsedCursor.createdAt,
      id: new Types.ObjectId(parsedCursor.id),
    };
  }

  const result = await listUsersForAdmin({
    role: query.role,
    status: query.status,
    q: query.q,
    limit: query.limit,
    cursor: decodedCursor,
  });

  const now = getNow(ctx);
  const items = result.items.map((record) =>
    toUserAdminDto(record, {
      now,
      heartbeatCutoffSeconds: ctx.config.heartbeatCutoffSeconds,
    }),
  );

  const lastItem = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && lastItem
      ? encodeAdminUsersCursor({
          createdAtIso: lastItem.createdAt.toISOString(),
          id: lastItem._id.toHexString(),
          filterDigest,
        })
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

export async function getAdminUserDetail(
  actorId: string,
  targetUserId: string,
  ctx: IdentityServiceContext,
): Promise<AdminUserDetail> {
  await assertActiveAdminActor(actorId);

  const parsedTargetId = ObjectIdSchema.safeParse(targetUserId);
  if (!parsedTargetId.success) {
    throw new IdentityDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'User not found.',
    });
  }

  const user = await findUserByIdLean(parsedTargetId.data);
  if (!user) {
    throw new IdentityDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'User not found.',
    });
  }

  const now = getNow(ctx);
  return {
    user: toUserAdminDto(user, {
      now,
      heartbeatCutoffSeconds: ctx.config.heartbeatCutoffSeconds,
    }),
    recentOrders: [],
    recentAssignments: [],
  };
}

export async function updateAdminUserStatus(
  actorId: string,
  targetUserId: string,
  input: UpdateUserStatusInput,
  ctx: IdentityServiceContext,
): Promise<UserAdmin> {
  const parsedTargetId = ObjectIdSchema.safeParse(targetUserId);
  if (!parsedTargetId.success) {
    throw new IdentityDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'User not found.',
    });
  }

  const now = getNow(ctx);
  let updatedUser: UserRecord | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminActor(actorId, session);
    // DSS §9 serialized last-admin guard: locks singleton StoreSettings doc in transaction.
    await bumpAdminGuardVersion(session, actor._id);

    const target = await findUserByIdWithPasswordHash(parsedTargetId.data, session);
    if (!target) {
      throw new IdentityDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'User not found.',
      });
    }

    if (target.version !== input.expectedVersion) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'User record was modified concurrently. Refresh and try again.',
      });
    }

    if (input.status === 'Suspended') {
      if (target.role === 'admin' && target.status === 'Active') {
        const activeAdminCount = await countActiveAdmins(session);
        if (activeAdminCount <= 1) {
          throw new IdentityDomainError({
            httpStatus: 409,
            code: 'LAST_ADMIN',
            message: 'Cannot suspend the last active administrator account.',
          });
        }
      }

      const updated = await UserModel.findOneAndUpdate(
        { _id: target._id, version: input.expectedVersion },
        {
          $set: {
            status: 'Suspended',
            isAvailable: false,
            suspendedAt: now,
            suspendedBy: actor._id,
            suspensionReason: input.reason.trim(),
          },
          $inc: {
            sessionVersion: 1,
            version: 1,
          },
        },
        { session, returnDocument: 'after' },
      )
        .lean<UserRecord>()
        .exec();

      if (!updated) {
        throw new IdentityDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'User record was modified concurrently. Refresh and retry.',
        });
      }

      await revokeAllUserSessionsForUser(target._id, now, session);

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: actor._id.toHexString(),
          action: 'user.suspended',
          entityType: 'User',
          entityId: target._id.toHexString(),
          before: {
            status: target.status,
            isAvailable: target.isAvailable,
            hasActiveTripLock: Boolean(target.activeOrderId || target.activeAssignmentId),
          },
          after: {
            status: updated.status,
            isAvailable: updated.isAvailable,
            hasActiveTripLock: Boolean(updated.activeOrderId || updated.activeAssignmentId),
          },
          reason: input.reason.trim(),
          correlationId: ctx.correlationId,
          operationKey: `user-status:${target._id.toHexString()}:${updated.version}`,
          occurredAt: now,
        },
        session,
      );

      updatedUser = updated;
      return;
    }

    // Reactivating / activating user -> verify activation completeness prerequisites.
    const googleLink = await AccountLinkModel.findOne({
      userId: target._id,
      provider: 'google',
    })
      .session(session)
      .lean()
      .exec();

    const hasAuthCredential = Boolean(target.passwordHash || googleLink);
    const hasEmailVerified = Boolean(target.emailVerifiedAt);
    const hasStaffPhoneVerified =
      target.role === 'customer' ? true : Boolean(target.phone && target.phoneVerifiedAt);

    if (!hasAuthCredential || !hasEmailVerified || !hasStaffPhoneVerified) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'ACTIVATION_INCOMPLETE',
        message:
          target.role === 'customer'
            ? 'Customer must verify email and set an authentication method before activation.'
            : 'Staff member must complete password setup, email verification, and phone verification before activation.',
      });
    }

    const updated = await UserModel.findOneAndUpdate(
      { _id: target._id, version: input.expectedVersion },
      {
        $set: {
          status: 'Active',
          activatedAt: target.activatedAt ?? now,
          suspendedAt: null,
          suspendedBy: null,
          suspensionReason: null,
        },
        $inc: { version: 1 },
      },
      { session, returnDocument: 'after' },
    )
      .lean<UserRecord>()
      .exec();

    if (!updated) {
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'User record was modified concurrently. Refresh and retry.',
      });
    }

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action: 'user.reactivated',
        entityType: 'User',
        entityId: target._id.toHexString(),
        before: { status: target.status },
        after: { status: updated.status },
        reason: input.reason.trim(),
        correlationId: ctx.correlationId,
        operationKey: `user-status:${target._id.toHexString()}:${updated.version}`,
        occurredAt: now,
      },
      session,
    );

    updatedUser = updated;
  });

  if (!updatedUser) {
    throw new Error('Failed to update user status');
  }

  return toUserAdminDto(updatedUser, {
    now,
    heartbeatCutoffSeconds: ctx.config.heartbeatCutoffSeconds,
  });
}

export async function bootstrapInitialAdmin(input: {
  email: string;
  name: string;
  phone: string;
  password: string;
  config: IdentityRuntimeConfig;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<{
  created: boolean;
  skippedReason?: string;
  userId: string;
  email: string;
}> {
  const now = input.now ?? new Date();
  const canonicalEmail = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password, input.config.bcryptCost);

  let outcome:
    | {
        created: boolean;
        skippedReason?: string;
        userId: string;
        email: string;
      }
    | undefined;

  await withTransaction(async (session) => {
    const existingByEmail = await findUserByNormalizedEmailLean(canonicalEmail, session);
    if (existingByEmail) {
      if (existingByEmail.role === 'admin' && existingByEmail.status === 'Active') {
        outcome = {
          created: false,
          skippedReason: 'ACTIVE_ADMIN_ALREADY_EXISTS',
          userId: existingByEmail._id.toHexString(),
          email: existingByEmail.email,
        };
        return;
      }
      throw new IdentityDomainError({
        httpStatus: 409,
        code: 'EMAIL_EXISTS',
        message: `User "${canonicalEmail}" already exists with role="${existingByEmail.role}" and status="${existingByEmail.status}".`,
      });
    }

    const adminUser = await createUserDocument(
      {
        name: input.name.trim(),
        email: input.email.trim(),
        normalizedEmail: canonicalEmail,
        passwordHash,
        role: 'admin',
        status: 'Active',
        emailVerifiedAt: now,
        phone: input.phone,
        phoneVerifiedAt: now,
        sessionVersion: 0,
        version: 0,
        isAvailable: false,
        activeOrderId: null,
        activeAssignmentId: null,
        createdBy: null,
        suspendedBy: null,
        suspendedAt: null,
        suspensionReason: null,
        activatedAt: now,
        lastLoginAt: null,
        lastSeenAt: null,
      },
      session,
    );

    await appendAuditLog(
      {
        actorType: 'System',
        actorId: null,
        action: 'admin.bootstrapped',
        entityType: 'User',
        entityId: adminUser._id.toHexString(),
        after: {
          role: 'admin',
          status: 'Active',
          bootstrap: true,
        },
        correlationId: input.correlationId,
        operationKey: `admin-bootstrap:${adminUser._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );

    outcome = {
      created: true,
      userId: adminUser._id.toHexString(),
      email: adminUser.email,
    };
  });

  if (!outcome) {
    throw new Error('Admin bootstrap did not produce an outcome');
  }

  // Ensure AuditLogModel reference is retained cleanly.
  void AuditLogModel;
  return outcome;
}
