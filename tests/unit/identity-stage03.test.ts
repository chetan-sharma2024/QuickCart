import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import {
  AdminUsersListQuerySchema,
  PASSWORD_POLICY,
  PasswordSchema,
  RegisterInputSchema,
  ResendStaffInviteInputSchema,
  STAGE_03_COLLECTION_NAMES,
  StaffActivateInputSchema,
  StaffInviteInputSchema,
  UpdateMeInputSchema,
  UpdateUserStatusInputSchema,
  parseWebEnv,
  type AccountMessageDecryptedPayload,
} from '@quickcart/contracts';
import {
  DUMMY_BCRYPT_HASH,
  computeAccountTokenDigest,
  computeAdminFilterDigest,
  createInMemorySlidingWindowRateLimiter,
  decodeAdminUsersCursor,
  encodeAdminUsersCursor,
  generateNumericOtp,
  generateOpaqueToken,
  hashPassword,
  timingSafeCompareStrings,
  toUserAdminDto,
  toUserSelfDto,
  verifyPasswordConstantTime,
} from '@quickcart/domain';
import {
  AccountMessagingError,
  decryptAccountMessagePayload,
  encryptAccountMessagePayload,
  renderAccountMessageContent,
} from '@quickcart/integrations';
import {
  AccountLinkModel,
  AccountTokenModel,
  ROOT_SCHEMA_OPTIONS,
  UserModel,
  UserSessionModel,
  getStage03IndexManifest,
  type UserRecord,
} from '@quickcart/persistence';

describe('Stage 03 Identity, Contracts, Crypto & Redaction', () => {
  it('registers strictly the 4 Stage 03 DSS identity collections with autoIndex: false', () => {
    expect(STAGE_03_COLLECTION_NAMES).toEqual([
      'users',
      'accountlinks',
      'accounttokens',
      'usersessions',
    ]);
    expect(ROOT_SCHEMA_OPTIONS.autoIndex).toBe(false);
    expect(UserModel.collection.collectionName).toBe('users');
    expect(AccountLinkModel.collection.collectionName).toBe('accountlinks');
    expect(AccountTokenModel.collection.collectionName).toBe('accounttokens');
    expect(UserSessionModel.collection.collectionName).toBe('usersessions');

    const coreIndexes = getStage03IndexManifest({ enableApprovedRetentionTtl: false });
    expect(coreIndexes.some((idx) => idx.optionalRetentionTtl)).toBe(false);
    expect(coreIndexes.some((idx) => idx.name === 'users_normalizedEmail_uq' && idx.unique)).toBe(
      true,
    );
    expect(
      coreIndexes.some((idx) => idx.name === 'accounttokens_tokenDigest_uq' && idx.unique),
    ).toBe(true);
    expect(coreIndexes.some((idx) => idx.name === 'usersessions_sessionId_uq' && idx.unique)).toBe(
      true,
    );

    const ttlIndexes = getStage03IndexManifest({ enableApprovedRetentionTtl: true });
    expect(ttlIndexes.some((idx) => idx.name === 'accounttokens_purgeAt_ttl')).toBe(true);
    expect(ttlIndexes.some((idx) => idx.name === 'usersessions_purgeAt_ttl')).toBe(true);
  });

  it('enforces strict input validation schemas and prevents client role escalation', () => {
    expect(PASSWORD_POLICY.minLength).toBe(8);
    expect(PasswordSchema.safeParse('Passw0rd1').success).toBe(true);
    expect(PasswordSchema.safeParse('short1').success).toBe(false);
    expect(PasswordSchema.safeParse('OnlyLettersHere').success).toBe(false);
    expect(PasswordSchema.safeParse('1234567890').success).toBe(false);

    // RegisterInputSchema must reject arbitrary role fields
    expect(
      RegisterInputSchema.safeParse({
        name: 'Aarav Sharma',
        email: 'aarav@example.com',
        password: 'Password123',
        role: 'admin',
      }).success,
    ).toBe(false);

    // StaffInviteInputSchema only accepts admin or delivery, never customer
    expect(
      StaffInviteInputSchema.safeParse({
        email: 'courier@example.com',
        role: 'delivery',
      }).success,
    ).toBe(true);
    expect(
      StaffInviteInputSchema.safeParse({
        email: 'customer@example.com',
        role: 'customer',
      }).success,
    ).toBe(false);

    // UpdateMeInputSchema requires expectedVersion and at least one field
    expect(UpdateMeInputSchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(UpdateMeInputSchema.safeParse({ name: 'New Name', expectedVersion: 0 }).success).toBe(
      true,
    );

    // UpdateUserStatusInputSchema requires reason >= 3 chars and ModifiableUserStatus only
    expect(
      UpdateUserStatusInputSchema.safeParse({
        status: 'PendingActivation',
        reason: 'Invalid',
        expectedVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      UpdateUserStatusInputSchema.safeParse({
        status: 'Suspended',
        reason: 'ab',
        expectedVersion: 0,
      }).success,
    ).toBe(false);
    expect(
      UpdateUserStatusInputSchema.safeParse({
        status: 'Suspended',
        reason: 'Policy review completed',
        expectedVersion: 1,
      }).success,
    ).toBe(true);

    expect(ResendStaffInviteInputSchema.safeParse({ expectedVersion: 2 }).success).toBe(true);
    expect(
      StaffActivateInputSchema.safeParse({
        token: 'a_valid_token_of_sufficient_length',
        name: 'Riya Verma',
        password: 'Password123',
        phone: '+919876543210',
      }).success,
    ).toBe(true);
    expect(AdminUsersListQuerySchema.safeParse({ role: 'admin', unknownParam: 'x' }).success).toBe(
      false,
    );
  });

  it('hashes passwords, binds token digests by purpose & contact, preserves leading-zero OTPs, and enforces constant-time compare', async () => {
    const hash = await hashPassword('QuickCart99!', 4);
    expect(await verifyPasswordConstantTime('QuickCart99!', hash)).toBe(true);
    expect(await verifyPasswordConstantTime('WrongPass1!', hash)).toBe(false);
    expect(await verifyPasswordConstantTime('AnyPass1!', undefined)).toBe(false);
    expect(DUMMY_BCRYPT_HASH.startsWith('$2b$')).toBe(true);

    const tokenA = generateOpaqueToken();
    const tokenB = generateOpaqueToken();
    expect(tokenA).not.toBe(tokenB);
    expect(tokenA.length).toBeGreaterThanOrEqual(32);

    const dEmail = computeAccountTokenDigest(
      { secret: tokenA, purpose: 'EmailVerify' },
      { environment: 'test' },
    );
    const dReset = computeAccountTokenDigest(
      { secret: tokenA, purpose: 'PasswordReset' },
      { environment: 'test' },
    );
    expect(dEmail.digest).not.toBe(dReset.digest);
    expect(dEmail.keyId).toBe('local-hmac-v1');

    const otpDigestA = computeAccountTokenDigest(
      {
        secret: '004219',
        purpose: 'PhoneVerify',
        userId: '507f1f77bcf86cd799439011',
        targetKey: '+919876543210',
      },
      { environment: 'test' },
    );
    const otpDigestB = computeAccountTokenDigest(
      {
        secret: '004219',
        purpose: 'PhoneVerify',
        userId: '507f1f77bcf86cd799439011',
        targetKey: '+919876543211',
      },
      { environment: 'test' },
    );
    expect(otpDigestA.digest).not.toBe(otpDigestB.digest);

    for (let i = 0; i < 20; i++) {
      const otp = generateNumericOtp();
      expect(otp).toMatch(/^\d{6}$/);
    }

    expect(timingSafeCompareStrings('abc123', 'abc123')).toBe(true);
    expect(timingSafeCompareStrings('abc123', 'abc124')).toBe(false);
    expect(timingSafeCompareStrings('abc123', 'abc')).toBe(false);

    expect(() =>
      computeAccountTokenDigest(
        { secret: tokenA, purpose: 'EmailVerify' },
        { environment: 'production' },
      ),
    ).toThrow(/ACCOUNT_TOKEN_HMAC_KEY/);
  });

  it('encrypts/decrypts AccountMessage payloads via AES-256-GCM and rejects tampering', () => {
    const payload: AccountMessageDecryptedPayload = {
      recipientPhone: '+919876543210',
      recipientName: 'Meera Nair',
      purpose: 'PhoneVerify',
      otpCode: '004219',
      expiresAtIso: '2026-12-05T12:30:00.000Z',
    };

    const encrypted = encryptAccountMessagePayload(payload, { environment: 'test' });
    expect(encrypted.ciphertext).not.toContain('004219');
    expect(encrypted.ciphertext).not.toContain('Meera');

    const decrypted = decryptAccountMessagePayload(encrypted.ciphertext, { environment: 'test' });
    expect(decrypted.otpCode).toBe('004219');

    const rendered = renderAccountMessageContent(decrypted);
    expect(rendered.channel).toBe('sms');
    expect(rendered.body).toContain('004219');

    const parts = encrypted.ciphertext.split('.');
    expect(parts).toHaveLength(4);
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.AAAAAAAAAAAAAAAAAAAAAA`;
    expect(() => decryptAccountMessagePayload(tampered, { environment: 'test' })).toThrow(
      AccountMessagingError,
    );
  });

  it('enforces sliding-window rate limits with Retry-After seconds', () => {
    const limiter = createInMemorySlidingWindowRateLimiter();
    const base = new Date('2026-12-05T10:00:00.000Z');

    expect(limiter.consume('k1', 2, 60, base).allowed).toBe(true);
    expect(limiter.consume('k1', 2, 60, new Date(base.getTime() + 5000)).allowed).toBe(true);

    const blocked = limiter.consume('k1', 2, 60, new Date(base.getTime() + 10_000));
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(50);

    const recovered = limiter.consume('k1', 2, 60, new Date(base.getTime() + 61_000));
    expect(recovered.allowed).toBe(true);
  });

  it('projects redacted UserSelf & UserAdmin DTOs and validates filter-bound pagination cursors', () => {
    const now = new Date('2026-12-05T11:00:00.000Z');
    const record: UserRecord & { passwordHash?: string } = {
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      name: 'Rohan Mehta',
      email: 'rohan@quickcart.local',
      normalizedEmail: 'rohan@quickcart.local',
      passwordHash: '$2b$10$secretHashValueMustNeverLeak',
      role: 'delivery',
      status: 'Active',
      emailVerifiedAt: new Date('2026-12-05T08:00:00.000Z'),
      phone: '+919876543210',
      phoneVerifiedAt: new Date('2026-12-05T08:05:00.000Z'),
      sessionVersion: 2,
      version: 4,
      lastLoginAt: new Date('2026-12-05T10:30:00.000Z'),
      lastSeenAt: new Date('2026-12-05T10:59:30.000Z'),
      isAvailable: true,
      activeOrderId: new Types.ObjectId('507f1f77bcf86cd799439099'),
      activeAssignmentId: new Types.ObjectId('507f1f77bcf86cd799439098'),
      createdBy: null,
      suspendedBy: null,
      suspendedAt: null,
      suspensionReason: null,
      activatedAt: new Date('2026-12-05T08:05:00.000Z'),
      createdAt: new Date('2026-12-05T07:00:00.000Z'),
      updatedAt: new Date('2026-12-05T10:59:30.000Z'),
    };

    const selfDto = toUserSelfDto(record, { googleLinked: false, hasPassword: true });
    expect(Object.prototype.hasOwnProperty.call(selfDto, 'passwordHash')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(selfDto, 'sessionVersion')).toBe(false);
    expect(selfDto.hasPassword).toBe(true);

    const adminDtoOnline = toUserAdminDto(record, { now, heartbeatCutoffSeconds: 90 });
    expect(adminDtoOnline.isOnline).toBe(true);
    expect(adminDtoOnline.hasActiveTripLock).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(adminDtoOnline, 'passwordHash')).toBe(false);

    const adminDtoOffline = toUserAdminDto(record, {
      now: new Date(now.getTime() + 120_000),
      heartbeatCutoffSeconds: 90,
    });
    expect(adminDtoOffline.isOnline).toBe(false);

    const filterA = computeAdminFilterDigest({ role: 'delivery', status: 'Active' });
    const filterB = computeAdminFilterDigest({ role: 'admin', status: 'Active' });
    const cursor = encodeAdminUsersCursor({
      createdAtIso: record.createdAt.toISOString(),
      id: record._id.toHexString(),
      filterDigest: filterA,
    });

    expect(decodeAdminUsersCursor(cursor, filterA)).not.toBeNull();
    expect(decodeAdminUsersCursor(cursor, filterB)).toBeNull();
    expect(decodeAdminUsersCursor('tampered-cursor', filterA)).toBeNull();
  });

  it('requires paired Google OAuth env vars and strict identity secrets in staging/production', () => {
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        GOOGLE_CLIENT_ID: 'only-id-no-secret',
      }),
    ).toThrow(/GOOGLE_CLIENT_SECRET/);

    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'production',
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://cluster.example.net/quickcart_prod',
        APP_ORIGIN: 'https://quickcart.example.com',
        NEXT_PUBLIC_SOCKET_URL: 'https://ws.quickcart.example.com',
      }),
    ).toThrow(/ACCOUNT_TOKEN_HMAC_KEY/);
  });
});
