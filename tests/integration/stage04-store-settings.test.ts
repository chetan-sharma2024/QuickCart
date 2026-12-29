import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveCorrelationId, toGeoPoint } from '@quickcart/contracts';
import {
  bootstrapInitialAdmin,
  evaluateCheckoutServiceability,
  getAdminStoreSettings,
  getPublicStoreSettings,
  inviteStaff,
  registerCustomer,
  updateAdminStoreSettings,
  validateActiveSessionFromDb,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
  type StoreSettingsServiceContext,
} from '@quickcart/domain';
import {
  AuditLogModel,
  StoreSettingsModel,
  UserModel,
  UserSessionModel,
  connectToDatabase,
  disconnectFromDatabase,
  runAllMigrations,
  seedDevelopmentStoreSettings,
} from '@quickcart/persistence';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: 'stage04-test-hmac-key-material-32chars',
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

function makeIdentityCtx(overrides: Partial<IdentityServiceContext> = {}): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(undefined),
    clientIp: '127.0.0.1',
    dispatchNow: true,
    ...overrides,
  };
}

function makeStoreCtx(
  overrides: Partial<StoreSettingsServiceContext> = {},
): StoreSettingsServiceContext {
  return {
    config: {},
    correlationId: resolveCorrelationId(undefined),
    now: new Date('2026-12-07T06:00:00.000Z'), // Monday 11:30 Asia/Kolkata
    ...overrides,
  };
}

describeLiveReplicaSet('Stage 04 Store Configuration & Serviceability (Live Replica Set)', () => {
  let adminUserId = '';
  let customerUserId = '';

  beforeAll(async () => {
    await connectToDatabase(LIVE_MONGODB_URI, 5000);
    await runAllMigrations();
  });

  beforeEach(async () => {
    await Promise.all([
      UserModel.deleteMany({}).exec(),
      UserSessionModel.deleteMany({}).exec(),
      StoreSettingsModel.deleteMany({}).exec(),
      AuditLogModel.deleteMany({}).exec(),
    ]);

    // Drop optional catalog/order docs used in currency-lock checks if present
    const nativeDb = StoreSettingsModel.db.db;
    if (nativeDb) {
      await Promise.all([
        nativeDb.collection('groceryitems').deleteMany({}),
        nativeDb.collection('orders').deleteMany({}),
      ]);
    }

    await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });

    const adminBoot = await bootstrapInitialAdmin({
      name: 'Store Owner Admin',
      email: 'owner@quickcart.test',
      password: 'AdminPassword123',
      phone: '+919876543210',
      config: TEST_IDENTITY_CONFIG,
      correlationId: resolveCorrelationId(undefined),
    });
    adminUserId = adminBoot.userId;

    await registerCustomer(
      {
        name: 'Test Customer',
        email: 'customer@quickcart.test',
        password: 'CustomerPassword123',
      },
      makeIdentityCtx(),
    );
    const customerDoc = await UserModel.findOne({ normalizedEmail: 'customer@quickcart.test' })
      .lean()
      .exec();
    if (!customerDoc) {
      throw new Error('Expected customerDoc to be created');
    }
    customerUserId = customerDoc._id.toHexString();
  });

  afterAll(async () => {
    await disconnectFromDatabase().catch(() => undefined);
  });

  it('returns 503 STORE_UNCONFIGURED on public API-022 until location is configured, while allowing admin API-079 read (TC-022 / TC-079)', async () => {
    await expect(getPublicStoreSettings()).rejects.toMatchObject({
      httpStatus: 503,
      code: 'STORE_UNCONFIGURED',
    });

    const initialAdminView = await getAdminStoreSettings();
    expect(initialAdminView.storeKey).toBe('default');
    expect(initialAdminView.isOrderingEnabled).toBe(false);
    expect(initialAdminView.location).toBeUndefined();
    expect(initialAdminView.version).toBe(0);
  });

  it('rejects non-admin or invalid actors and enables full store configuration with audit & seed idempotency (TC-079 / TC-080)', async () => {
    await expect(
      updateAdminStoreSettings(
        customerUserId,
        { name: 'Hijacked', expectedVersion: 0 },
        makeStoreCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    // Enabling ordering without location/hours/payment fails 409 SETTINGS_INVALID
    await expect(
      updateAdminStoreSettings(
        adminUserId,
        { isOrderingEnabled: true, expectedVersion: 0 },
        makeStoreCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'SETTINGS_INVALID' });

    // Enabling stripe without server Stripe keys fails 409 PROVIDER_NOT_READY
    await expect(
      updateAdminStoreSettings(
        adminUserId,
        {
          location: toGeoPoint(26.9124, 75.7873),
          enabledPaymentMethods: ['cod', 'stripe'],
          expectedVersion: 0,
        },
        makeStoreCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'PROVIDER_NOT_READY' });

    const configured = await updateAdminStoreSettings(
      adminUserId,
      {
        name: 'QuickCart Jaipur Store',
        contactPhone: '+919876543210',
        contactEmail: 'care@quickcart.test',
        location: toGeoPoint(26.9124, 75.7873),
        deliveryRadiusMeters: 5000,
        businessHours: [{ day: 1, startMinute: 540, endMinute: 1260 }],
        isOrderingEnabled: true,
        minimumSubtotalMinor: 10000,
        deliveryFeeMinor: 3000,
        freeDeliveryThresholdMinor: 50000,
        enabledPaymentMethods: ['cod'],
        expectedVersion: 0,
      },
      makeStoreCtx(),
    );

    expect(configured.version).toBe(1);
    expect(configured.isOrderingEnabled).toBe(true);

    // adminGuardVersion remains untouched
    const rawSettings = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean().exec();
    expect(rawSettings?.adminGuardVersion).toBe(0);

    // AuditLog recorded redacted store.settings.updated entry
    const auditLogs = await AuditLogModel.find({
      entityType: 'StoreSettings',
      action: 'store.settings.updated',
    })
      .lean()
      .exec();
    expect(auditLogs).toHaveLength(1);

    // Re-running db:seed:dev preserves admin-configured settings ($setOnInsert only)
    await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
    const afterSeed = await getAdminStoreSettings();
    expect(afterSeed.name).toBe('QuickCart Jaipur Store');
    expect(afterSeed.version).toBe(1);
    expect(afterSeed.isOrderingEnabled).toBe(true);

    // Public settings open during Monday hours, closed outside hours
    const publicOpen = await getPublicStoreSettings({
      now: new Date('2026-12-07T06:00:00.000Z'), // Mon 11:30 IST
    });
    expect(publicOpen.isAcceptingOrders).toBe(true);
    expect((publicOpen as Record<string, unknown>)['location']).toBeUndefined();

    const publicClosed = await getPublicStoreSettings({
      now: new Date('2026-12-07T16:00:00.000Z'), // Mon 21:30 IST
    });
    expect(publicClosed.isAcceptingOrders).toBe(false);
    expect(publicClosed.closedReason).toMatch(/outside configured business hours/i);

    // Serviceability evaluation matches inclusive radius & subtotal rules
    const insideEval = await evaluateCheckoutServiceability(
      {
        deliveryLocation: toGeoPoint(26.92, 75.79),
        subtotalMinor: 52000,
      },
      { now: new Date('2026-12-07T06:00:00.000Z') },
    );
    expect(insideEval.serviceable).toBe(true);
    expect(insideEval.isAcceptingOrders).toBe(true);
    expect(insideEval.pricing?.qualifiesForFreeDelivery).toBe(true);
    expect(insideEval.pricing?.deliveryFeeMinor).toBe(0);
    expect(insideEval.pricing?.taxMinor).toBe(0);

    const outsideEval = await evaluateCheckoutServiceability(
      {
        deliveryLocation: toGeoPoint(27.05, 75.95),
        subtotalMinor: 9000,
      },
      { now: new Date('2026-12-07T06:00:00.000Z') },
    );
    expect(outsideEval.serviceable).toBe(false);
    expect(outsideEval.pricing?.meetsMinimumSubtotal).toBe(false);
  });

  it('rejects concurrent conflicting edits with 409 VERSION_CONFLICT and rolls back on transaction failure (TC-080)', async () => {
    const [first, second] = await Promise.allSettled([
      updateAdminStoreSettings(
        adminUserId,
        { name: 'Branch A', expectedVersion: 0 },
        makeStoreCtx(),
      ),
      updateAdminStoreSettings(
        adminUserId,
        { name: 'Branch B', expectedVersion: 0 },
        makeStoreCtx(),
      ),
    ]);

    const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
    const rejected = [first, second].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ httpStatus: 409, code: 'VERSION_CONFLICT' });

    // Simulated audit-write failure rolls back version & name atomically
    await expect(
      updateAdminStoreSettings(
        adminUserId,
        { name: 'Rolled Back Name', expectedVersion: 1 },
        makeStoreCtx(),
        {
          beforeAuditCommit: () => Promise.reject(new Error('Simulated audit commit failure')),
        },
      ),
    ).rejects.toThrow(/Simulated audit commit failure/);

    const afterRollback = await getAdminStoreSettings();
    expect(afterRollback.version).toBe(1);
    expect(afterRollback.name).not.toBe('Rolled Back Name');
  });

  it('enforces CURRENCY_LOCKED when catalog/financial records exist or inspection fails, and keeps Stage 03 auth intact', async () => {
    const nativeDb = StoreSettingsModel.db.db;
    expect(nativeDb).toBeDefined();
    await nativeDb
      ?.collection('orders')
      .insertOne({ _id: new Types.ObjectId(), createdAt: new Date() });

    await expect(
      updateAdminStoreSettings(
        adminUserId,
        { currency: 'USD', expectedVersion: 0 },
        makeStoreCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CURRENCY_LOCKED' });

    await expect(
      updateAdminStoreSettings(
        adminUserId,
        { currency: 'USD', expectedVersion: 0 },
        makeStoreCtx(),
        {
          inspectActivityLocks: () =>
            Promise.resolve({
              verified: false,
              hasCatalogRecords: false,
              hasFinancialRecords: false,
            }),
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CURRENCY_LOCKED' });

    // Stage 03 regression check: staff invite + session revocation check still works alongside Stage 04
    const invite = await inviteStaff(
      adminUserId,
      { role: 'delivery', email: 'courier.s04@quickcart.test' },
      'stage04-regression-key',
      makeIdentityCtx(),
    );
    expect(invite.data.status).toBe('PendingActivation');

    await expect(
      validateActiveSessionFromDb(
        { userId: adminUserId, sessionId: 'missing-sid', sessionVersion: 0 },
        { now: new Date() },
      ),
    ).rejects.toMatchObject({ httpStatus: 401, code: 'SESSION_REVOKED' });
  });
});
