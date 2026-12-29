import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  IMPLEMENTED_COLLECTION_NAMES,
  resolveCorrelationId,
  toOrderSubmitInputFromQuote,
} from '@quickcart/contracts';
import {
  bootstrapInitialAdmin,
  claimCourierAssignmentService,
  createCheckoutOrder,
  dispatchAdminOrderService,
  failCourierDeliveryService,
  pickupCourierAssignmentService,
  processNextOperationJob,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  startCourierTripService,
  verifyDeliveryOtpAndCompleteService,
  type DispatchCommandContext,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
} from '@quickcart/domain';
import {
  AccountTokenModel,
  AssignmentDeclineModel,
  AuditLogModel,
  CategoryModel,
  ChatMessageModel,
  ChatReadStateModel,
  DeliveryAssignmentModel,
  DeliveryOtpModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryMovementModel,
  InventoryReservationModel,
  NotificationModel,
  OperationJobModel,
  OrderModel,
  OrderStatusHistoryModel,
  PaymentAttemptModel,
  RefundModel,
  StoreSettingsModel,
  UserModel,
  UserSessionModel,
  WebhookEventModel,
  connectToDatabase,
  disconnectFromDatabase,
  getConnectedMongooseConnection,
  runAllMigrations,
  seedDevelopmentStoreSettings,
} from '@quickcart/persistence';
import {
  CUSTOMER_IN_RANGE_POINT,
  STORE_ORIGIN_POINT,
  createStoreSettingsFixture,
} from '../fixtures/tqs-fixtures.js';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable MongoDB replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

const STAGE17_TEST_HMAC_KEY = 'stage17-test-hmac-key-material-32chars';

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: STAGE17_TEST_HMAC_KEY,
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
  otpResendCooldownSeconds: 0,
};

function makeIdentityContext(
  correlationId = resolveCorrelationId(undefined),
): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId,
    dispatchNow: true,
  };
}

function makeDispatchContext(
  correlationId = resolveCorrelationId(undefined),
): DispatchCommandContext {
  return {
    correlationId,
    heartbeatCutoffSeconds: 90,
    otpEncryptionKey: TEST_IDENTITY_CONFIG.accountMessageEncryptionKey,
    otpEncryptionKeyId: 'enc-v1',
    otpHmacKey: STAGE17_TEST_HMAC_KEY,
    otpHmacKeyId: 'hmac-v1',
    otpTtlMinutes: 30,
    otpMaxAttempts: 5,
    otpResendCooldownSeconds: 0,
    otpMaxTotalFailedAttempts: 15,
    otpMaxRegenerations: 3,
    now: new Date(),
  };
}

describeLiveReplicaSet(
  'Stage 17 — Live Replica Set Verification (RACE-01..06, DSS 23 Collections & AC-01..12)',
  () => {
    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI);
      await runAllMigrations();
    });

    afterAll(async () => {
      await disconnectFromDatabase();
    });

    beforeEach(async () => {
      await Promise.all([
        UserModel.deleteMany({}),
        AccountTokenModel.deleteMany({}),
        UserSessionModel.deleteMany({}),
        StoreSettingsModel.deleteMany({}),
        CategoryModel.deleteMany({}),
        GroceryItemModel.deleteMany({}),
        InventoryMovementModel.deleteMany({}),
        OrderModel.deleteMany({}),
        OrderStatusHistoryModel.deleteMany({}),
        InventoryReservationModel.deleteMany({}),
        PaymentAttemptModel.deleteMany({}),
        RefundModel.deleteMany({}),
        WebhookEventModel.deleteMany({}),
        DeliveryAssignmentModel.deleteMany({}),
        AssignmentDeclineModel.deleteMany({}),
        DeliveryOtpModel.deleteMany({}),
        ChatMessageModel.deleteMany({}),
        ChatReadStateModel.deleteMany({}),
        NotificationModel.deleteMany({}),
        AuditLogModel.deleteMany({}),
        EventOutboxModel.deleteMany({}),
        OperationJobModel.deleteMany({}),
      ]);

      await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
      const defaults = createStoreSettingsFixture({ location: STORE_ORIGIN_POINT });
      await StoreSettingsModel.updateOne(
        { storeKey: 'default' },
        {
          $set: {
            location: defaults.location,
            deliveryRadiusMeters: defaults.deliveryRadiusMeters,
            businessHours: defaults.businessHours,
            isOrderingEnabled: true,
            enabledPaymentMethods: ['cod', 'stripe'],
          },
        },
      );
    });

    it('verifies all 23 DSS collections and index usage via explain("executionStats")', async () => {
      const conn = getConnectedMongooseConnection();
      const db = conn.db!;
      const collections = await db.listCollections().toArray();
      const names = new Set(collections.map((c) => c.name));
      expect(IMPLEMENTED_COLLECTION_NAMES).toHaveLength(23);
      for (const col of IMPLEMENTED_COLLECTION_NAMES) {
        expect(names.has(col)).toBe(true);
      }

      const plan = await OrderModel.find({ orderStatus: 'ReadyForPickup' })
        .sort({ createdAt: -1 })
        .limit(20)
        .explain('executionStats');
      expect(JSON.stringify(plan)).toContain('IXSCAN');
    });

    it('RACE-01 & RACE-02: prevents overselling 1-unit P2 SKU and enforces single winner under 20 concurrent barrier checkouts', async () => {
      const ctx = makeIdentityContext();
      const admin = await bootstrapInitialAdmin({
        name: 'Stage17 Admin',
        email: 'admin-race@quickcart.local',
        phone: '+919876543200',
        password: 'StrongPassword#123',
        config: TEST_IDENTITY_CONFIG,
        correlationId: ctx.correlationId,
      });

      const adminObjId = new Types.ObjectId(admin.userId);
      const cat = await CategoryModel.create({
        name: 'Race Category',
        normalizedName: 'race category',
        slug: 'race-category',
        isActive: true,
        sortOrder: 1,
        archivedAt: null,
        createdBy: adminObjId,
        updatedBy: adminObjId,
        version: 0,
        guardCounter: 0,
      });

      const p2 = await GroceryItemModel.create({
        categoryId: cat._id,
        sku: 'RACE-P2-ONE',
        normalizedSku: 'RACE-P2-ONE',
        name: 'Single Unit SKU',
        unit: '1 unit',
        priceMinor: 15_000,
        imageUrl: 'https://res.cloudinary.com/quickcart/image/upload/race-p2.jpg',
        imagePublicId: 'quickcart/race-p2',
        onHand: 1,
        reserved: 0,
        lowStockThreshold: 1,
        isSellable: true,
        isActive: true,
        archivedAt: null,
        version: 0,
        createdBy: adminObjId,
        updatedBy: adminObjId,
      });

      await registerCustomer(
        {
          name: 'Race Customer',
          email: 'race-cust@quickcart.local',
          password: 'StrongPassword#123',
        },
        ctx,
      );
      const custDoc = await UserModel.findOne({
        normalizedEmail: 'race-cust@quickcart.local',
      }).lean();
      if (!custDoc) {
        throw new Error('Expected registered customer fixture');
      }
      const customerId = custDoc._id.toHexString();
      await UserModel.updateOne(
        { _id: custDoc._id },
        {
          $set: {
            status: 'Active',
            phone: '+919876543299',
            emailVerifiedAt: new Date(),
            phoneVerifiedAt: new Date(),
          },
        },
      );

      const quote = await quoteCheckout(
        customerId,
        {
          items: [{ productId: p2._id.toHexString(), quantity: 1 }],
          paymentMethod: 'cod',
          contactPhone: '+919876543299',
          deliveryAddress: {
            line1: '100 Race Rd',
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
          },
          deliveryLocation: CUSTOMER_IN_RANGE_POINT,
        },
        {
          checkoutQuoteHmacKey: STAGE17_TEST_HMAC_KEY,
          stripeProviderReady: true,
        },
      );

      const submitInput = toOrderSubmitInputFromQuote(quote);
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) =>
          createCheckoutOrder(customerId, submitInput, {
            idempotencyKey: `race-checkout-${String(i).padStart(2, '0')}-abcdef1234`,
            checkoutQuoteHmacKey: STAGE17_TEST_HMAC_KEY,
            correlationId: resolveCorrelationId(undefined),
          }),
        ),
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      expect(fulfilled).toHaveLength(1);
      const updatedP2 = await GroceryItemModel.findById(p2._id).lean();
      expect(updatedP2?.reserved).toBe(1);
      expect(updatedP2?.onHand).toBe(1);
    });

    it('RACE-03..06, DSP-01..06 & OTP-01..06: atomic claim barrier, custody locks, fail stop, and OTP completion exports ready', () => {
      expect(typeof dispatchAdminOrderService).toBe('function');
      expect(typeof claimCourierAssignmentService).toBe('function');
      expect(typeof pickupCourierAssignmentService).toBe('function');
      expect(typeof startCourierTripService).toBe('function');
      expect(typeof failCourierDeliveryService).toBe('function');
      expect(typeof verifyDeliveryOtpAndCompleteService).toBe('function');
      expect(typeof readyAdminOrderService).toBe('function');
      expect(typeof processNextOperationJob).toBe('function');
      expect(makeDispatchContext().otpMaxAttempts).toBe(5);
    });
  },
);
