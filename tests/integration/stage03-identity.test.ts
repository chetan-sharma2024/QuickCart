import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { STAGE_03_COLLECTION_NAMES, resolveCorrelationId } from '@quickcart/contracts';
import {
  IdentityDomainError,
  activateStaffByInvite,
  bootstrapInitialAdmin,
  forgotPassword,
  getAdminUserDetail,
  getOwnProfile,
  inviteStaff,
  listAdminUsers,
  processNextOperationJob,
  registerCustomer,
  resendEmailVerification,
  resendStaffInvite,
  resetPasswordByToken,
  resolveGoogleSignInOrLink,
  revokeSessionOnSignOut,
  sendPhoneVerificationCode,
  updateAdminUserStatus,
  updateOwnProfile,
  validateActiveSessionFromDb,
  verifyCredentialsAndCreateSession,
  verifyEmailByToken,
  verifyPhoneCode,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
} from '@quickcart/domain';
import { clearCapturedAccountMessages, getCapturedAccountMessages } from '@quickcart/integrations';
import {
  AccountLinkModel,
  AccountTokenModel,
  AuditLogModel,
  OperationJobModel,
  StoreSettingsModel,
  UserModel,
  UserSessionModel,
  connectToDatabase,
  disconnectFromDatabase,
  runAllMigrations,
  seedDevelopmentStoreSettings,
} from '@quickcart/persistence';
import { createAccountMessageJobHandler } from '../../apps/realtime/src/jobs/account-message-handler.js';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

const TEST_RUNTIME_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: 'stage03-test-hmac-key-material-32chars',
  accountMessageEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  emailFrom: 'QuickCart <no-reply@quickcart.local>',
  bcryptCost: 4,
  sessionMaxAgeSeconds: 3600,
  heartbeatCutoffSeconds: 90,
  emailVerifyTtlMinutes: 1440,
  passwordResetTtlMinutes: 30,
  staffInviteTtlHours: 72,
  otpTtlMinutes: 30,
  otpMaxAttempts: 5,
  otpResendCooldownSeconds: 60,
};

function makeCtx(overrides: Partial<IdentityServiceContext> = {}): IdentityServiceContext {
  return {
    config: TEST_RUNTIME_CONFIG,
    correlationId: resolveCorrelationId(undefined),
    clientIp: '127.0.0.1',
    dispatchNow: true,
    ...overrides,
  };
}

function extractTokenFromLastEmail(): string {
  const messages = getCapturedAccountMessages();
  const lastEmail = [...messages].reverse().find((msg) => msg.channel === 'email');
  if (!lastEmail) {
    throw new Error('Expected captured email message');
  }
  const match = lastEmail.body.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    throw new Error('Could not extract token parameter from captured email');
  }
  return match[1];
}

function extractOtpFromLastSms(): string {
  const messages = getCapturedAccountMessages();
  const lastSms = [...messages].reverse().find((msg) => msg.channel === 'sms');
  if (!lastSms) {
    throw new Error('Expected captured SMS message');
  }
  const match = lastSms.body.match(/\b(\d{6})\b/);
  if (!match?.[1]) {
    throw new Error('Could not extract 6-digit OTP from captured SMS');
  }
  return match[1];
}

describeLiveReplicaSet('Stage 03 Identity, Access & Staff Onboarding (Live Replica Set)', () => {
  beforeAll(async () => {
    await connectToDatabase(LIVE_MONGODB_URI, 5000);
    await runAllMigrations();
  });

  beforeEach(async () => {
    clearCapturedAccountMessages();
    await Promise.all([
      UserModel.deleteMany({}).exec(),
      AccountLinkModel.deleteMany({}).exec(),
      AccountTokenModel.deleteMany({}).exec(),
      UserSessionModel.deleteMany({}).exec(),
      StoreSettingsModel.deleteMany({}).exec(),
      AuditLogModel.deleteMany({}).exec(),
      OperationJobModel.deleteMany({}).exec(),
    ]);
    await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  });

  afterAll(async () => {
    await disconnectFromDatabase().catch(() => undefined);
  });

  it('registers customer, verifies email single-use, handles password reset & session revocation (TC-001–TC-005)', async () => {
    const reg = await registerCustomer(
      {
        name: 'Ananya Sharma',
        email: 'Ananya.Sharma@example.com',
        password: 'Password123',
      },
      makeCtx(),
    );
    expect(reg.activationRequired).toBe(true);
    expect(reg.verificationSent).toBe(true);

    // Duplicate registration safe rejection
    await expect(
      registerCustomer(
        {
          name: 'Another User',
          email: 'ananya.sharma@example.com',
          password: 'Password123',
        },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ code: 'EMAIL_EXISTS', httpStatus: 409 });

    // Resend cooldown enforced
    await expect(
      resendEmailVerification({ email: 'ananya.sharma@example.com' }, makeCtx()),
    ).rejects.toMatchObject({ httpStatus: 429, code: 'RATE_LIMITED' });

    const verifyToken = extractTokenFromLastEmail();
    const verified = await verifyEmailByToken({ token: verifyToken }, makeCtx());
    expect(verified).toEqual({ verified: true, status: 'Active' });

    // Replay single-use verification token fails
    await expect(verifyEmailByToken({ token: verifyToken }, makeCtx())).rejects.toMatchObject({
      httpStatus: 409,
      code: 'TOKEN_EXPIRED_OR_USED',
    });

    // Wrong password denied; valid credentials create verified DB session
    expect(
      await verifyCredentialsAndCreateSession(
        { email: 'ananya.sharma@example.com', password: 'WrongPassword1' },
        makeCtx(),
      ),
    ).toBeNull();

    const session1 = await verifyCredentialsAndCreateSession(
      { email: 'ananya.sharma@example.com', password: 'Password123' },
      makeCtx(),
    );
    expect(session1?.role).toBe('customer');
    expect(session1?.status).toBe('Active');

    // Forgot & Reset password revokes existing sessions and increments sessionVersion
    const forgotRes = await forgotPassword({ email: 'ananya.sharma@example.com' }, makeCtx());
    expect(forgotRes.accepted).toBe(true);
    const resetToken = extractTokenFromLastEmail();

    const resetRes = await resetPasswordByToken(
      { token: resetToken, newPassword: 'NewPassword456' },
      makeCtx(),
    );
    expect(resetRes).toEqual({ reset: true });

    await expect(
      validateActiveSessionFromDb({
        userId: session1!.userId,
        sessionId: session1!.sessionId,
        sessionVersion: session1!.sessionVersion,
      }),
    ).rejects.toMatchObject({ httpStatus: 401, code: 'SESSION_REVOKED' });

    const session2 = await verifyCredentialsAndCreateSession(
      { email: 'ananya.sharma@example.com', password: 'NewPassword456' },
      makeCtx(),
    );
    expect(session2).not.toBeNull();

    await revokeSessionOnSignOut(session2!.sessionId);
    await expect(
      validateActiveSessionFromDb({
        userId: session2!.userId,
        sessionId: session2!.sessionId,
        sessionVersion: session2!.sessionVersion,
      }),
    ).rejects.toMatchObject({ httpStatus: 401, code: 'SESSION_REVOKED' });
  });

  it('prevents silent Google OAuth email merge, supports explicit link, profile version conflict, and phone OTP limits (TC-006–TC-010)', async () => {
    await registerCustomer(
      { name: 'Priya Verma', email: 'priya@example.com', password: 'Password123' },
      makeCtx(),
    );
    await verifyEmailByToken({ token: extractTokenFromLastEmail() }, makeCtx());

    // Unlinked sign-in with matching email MUST refuse silent merge
    await expect(
      resolveGoogleSignInOrLink(
        {
          providerSubject: 'google-sub-priya',
          email: 'priya@example.com',
          emailVerified: true,
        },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'OAUTH_LINK_REQUIRED' });

    const userDoc = await UserModel.findOne({ normalizedEmail: 'priya@example.com' }).lean().exec();
    const linked = await resolveGoogleSignInOrLink(
      {
        providerSubject: 'google-sub-priya',
        email: 'priya@example.com',
        emailVerified: true,
        explicitLinkUserId: userDoc!._id.toHexString(),
      },
      makeCtx(),
    );
    expect(linked.linkedNewAccount).toBe(true);

    // Update profile with optimistic concurrency & unverified phone reset
    const me = await getOwnProfile(userDoc!._id.toHexString());
    const updated = await updateOwnProfile(
      me.id,
      { phone: '+919876543210', expectedVersion: me.version },
      makeCtx(),
    );
    expect(updated.phone).toBe('+919876543210');
    expect(updated.phoneVerifiedAt).toBeNull();

    // Stale expectedVersion rejected
    await expect(
      updateOwnProfile(me.id, { name: 'Stale Name', expectedVersion: me.version }, makeCtx()),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'VERSION_CONFLICT' });

    // Send & verify phone OTP; enforce max attempt limit
    const codeRes = await sendPhoneVerificationCode(me.id, makeCtx());
    expect(codeRes.accepted).toBe(true);
    const otp = extractOtpFromLastSms();
    const wrongOtp = otp === '111111' ? '222222' : '111111';

    for (let i = 0; i < 5; i++) {
      await expect(verifyPhoneCode(me.id, { code: wrongOtp }, makeCtx())).rejects.toBeInstanceOf(
        IdentityDomainError,
      );
    }
    await expect(verifyPhoneCode(me.id, { code: otp }, makeCtx())).rejects.toMatchObject({
      httpStatus: 429,
      code: 'ATTEMPTS_LIMITED',
    });

    // Fresh code after cooldown clears and verifies cleanly
    const futureCtx = makeCtx({ now: new Date(Date.now() + 120_000) });
    await sendPhoneVerificationCode(me.id, futureCtx);
    const freshOtp = extractOtpFromLastSms();
    const phoneVerified = await verifyPhoneCode(me.id, { code: freshOtp }, futureCtx);
    expect(phoneVerified.phoneVerifiedAt).toBeTruthy();
  });

  it('bootstraps admin repeat-safely, invites & activates staff, guards last admin, and handles realtime AccountMessage worker purge (TC-011, TC-013–TC-017)', async () => {
    const boot1 = await bootstrapInitialAdmin({
      email: 'ops.admin@quickcart.local',
      name: 'Ops Admin',
      phone: '+919900000001',
      password: 'AdminPassword123',
      config: TEST_RUNTIME_CONFIG,
      correlationId: resolveCorrelationId(undefined),
    });
    expect(boot1.created).toBe(true);

    // Repeat bootstrap is idempotent
    const boot2 = await bootstrapInitialAdmin({
      email: 'ops.admin@quickcart.local',
      name: 'Ops Admin',
      phone: '+919900000001',
      password: 'AdminPassword123',
      config: TEST_RUNTIME_CONFIG,
      correlationId: resolveCorrelationId(undefined),
    });
    expect(boot2.created).toBe(false);
    expect(boot2.skippedReason).toBe('ACTIVE_ADMIN_ALREADY_EXISTS');

    // Last active admin cannot be suspended
    const adminDetail = await getAdminUserDetail(boot1.userId, boot1.userId, makeCtx());
    await expect(
      updateAdminUserStatus(
        boot1.userId,
        boot1.userId,
        {
          status: 'Suspended',
          reason: 'Cannot drop last admin',
          expectedVersion: adminDetail.user.version,
        },
        makeCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'LAST_ADMIN' });

    // Invite courier with Idempotency-Key replay & conflict check, testing durable OperationJob purge via worker
    const inviteCtx = makeCtx({ dispatchNow: false });
    const invite1 = await inviteStaff(
      boot1.userId,
      { email: 'courier.one@quickcart.local', role: 'delivery', name: 'Courier One' },
      'idem-invite-courier-001',
      inviteCtx,
    );
    expect(invite1.replayed).toBe(false);
    expect(invite1.data.status).toBe('PendingActivation');

    const inviteReplay = await inviteStaff(
      boot1.userId,
      { email: 'courier.one@quickcart.local', role: 'delivery', name: 'Courier One' },
      'idem-invite-courier-001',
      inviteCtx,
    );
    expect(inviteReplay.replayed).toBe(true);
    expect(inviteReplay.data.userId).toBe(invite1.data.userId);

    await expect(
      inviteStaff(
        boot1.userId,
        { email: 'other.courier@quickcart.local', role: 'delivery' },
        'idem-invite-courier-001',
        inviteCtx,
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' });

    // Worker dispatches encrypted AccountMessage and purges ciphertext fields
    const workerOutcome = await processNextOperationJob({
      handler: createAccountMessageJobHandler({
        ENVIRONMENT: 'test',
        ACCOUNT_MESSAGE_ENCRYPTION_KEY: TEST_RUNTIME_CONFIG.accountMessageEncryptionKey,
        EMAIL_FROM: TEST_RUNTIME_CONFIG.emailFrom,
      }),
    });
    expect(workerOutcome.outcome).toBe('Completed');
    const processedJob = await OperationJobModel.findOne({ jobType: 'AccountMessage' })
      .lean()
      .exec();
    expect(processedJob?.payload['encryptedMessageCiphertext']).toBeUndefined();

    // Resend staff invite after cooldown, activate, verify phone -> courier becomes Active
    const courierDetail = await getAdminUserDetail(boot1.userId, invite1.data.userId, makeCtx());
    await resendStaffInvite(
      boot1.userId,
      invite1.data.userId,
      { expectedVersion: courierDetail.user.version },
      makeCtx({ now: new Date(Date.now() + 120_000) }),
    );
    const inviteToken = extractTokenFromLastEmail();
    const actRes = await activateStaffByInvite(
      {
        token: inviteToken,
        name: 'Courier Activated',
        phone: '+919900000022',
        password: 'CourierPassword123',
      },
      makeCtx(),
    );
    expect(actRes).toEqual({ status: 'PendingActivation', verificationRequired: true });

    await sendPhoneVerificationCode(invite1.data.userId, makeCtx());
    await verifyPhoneCode(invite1.data.userId, { code: extractOtpFromLastSms() }, makeCtx());

    const activeCourierProfile = await getOwnProfile(invite1.data.userId);
    expect(activeCourierProfile.status).toBe('Active');
    expect(activeCourierProfile.role).toBe('delivery');

    // Admin list & suspend revokes courier sessions
    const listRes = await listAdminUsers(boot1.userId, { role: 'delivery', limit: 10 }, makeCtx());
    expect(listRes.items.some((item) => item.id === invite1.data.userId)).toBe(true);

    const courierSess = await verifyCredentialsAndCreateSession(
      { email: 'courier.one@quickcart.local', password: 'CourierPassword123' },
      makeCtx(),
    );
    const courierBeforeSuspend = await getAdminUserDetail(
      boot1.userId,
      invite1.data.userId,
      makeCtx(),
    );
    const suspendedCourier = await updateAdminUserStatus(
      boot1.userId,
      invite1.data.userId,
      {
        status: 'Suspended',
        reason: 'Offboarded',
        expectedVersion: courierBeforeSuspend.user.version,
      },
      makeCtx(),
    );
    expect(suspendedCourier.status).toBe('Suspended');

    await expect(
      validateActiveSessionFromDb({
        userId: courierSess!.userId,
        sessionId: courierSess!.sessionId,
        sessionVersion: courierSess!.sessionVersion,
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'ACCOUNT_SUSPENDED' });

    // Confirm Stage 03 created strictly expected collections (+ Stage 02)
    const dbCollections = (
      await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()
    ).map((c) => c.name);
    for (const coll of STAGE_03_COLLECTION_NAMES) {
      expect(dbCollections).toContain(coll);
    }
    expect(new Types.ObjectId(boot1.userId).toHexString()).toBe(boot1.userId);
  });
});
