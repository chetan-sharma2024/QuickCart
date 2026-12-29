import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveCorrelationId,
  toOrderSubmitInputFromQuote,
  type DeliveryAddress,
} from '@quickcart/contracts';
import {
  bootstrapInitialAdmin,
  createAdminCategory,
  createAdminProduct,
  createCodOrder,
  expireDueReservations,
  getCustomerOrderDetailService,
  listCustomerOrdersService,
  quoteCheckout,
  registerCustomer,
  sendPhoneVerificationCode,
  updateAdminProduct,
  updateAdminStoreSettings,
  updateOwnProfile,
  uploadValidatedMedia,
  verifyEmailByToken,
  verifyPhoneCode,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
} from '@quickcart/domain';
import {
  clearCapturedAccountMessages,
  getCapturedAccountMessages,
  type CloudinaryMediaConfig,
  type CloudinaryMediaTransport,
} from '@quickcart/integrations';
import {
  AuditLogModel,
  CategoryModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryMovementModel,
  InventoryReservationModel,
  OperationJobModel,
  OrderModel,
  OrderStatusHistoryModel,
  PaymentAttemptModel,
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

const TEST_HMAC_KEY = 'stage07-test-hmac-key-material-32chars';

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: TEST_HMAC_KEY,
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

const TEST_CLOUDINARY_CONFIG: CloudinaryMediaConfig = {
  cloudName: 'quickcart-test',
  apiKey: 'test_api_key',
  apiSecret: 'test_api_secret',
  uploadFolder: 'quickcart_test',
  maxUploadBytes: 5 * 1024 * 1024,
};

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const DELIVERY_ADDRESS: DeliveryAddress = {
  line1: '18 Residency Road',
  line2: 'Floor 2',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560025',
  deliveryInstructions: 'Leave with building guard if away',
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

function createMockCloudinaryTransport(): CloudinaryMediaTransport {
  return {
    uploadImage(input) {
      const fullPublicId = `${input.folder}/${input.publicId}`;
      return Promise.resolve({
        publicId: fullPublicId,
        secureUrl: `https://res.cloudinary.com/${input.cloudName}/image/upload/v1/${fullPublicId}.png`,
        optimizedUrl: `https://res.cloudinary.com/${input.cloudName}/image/upload/f_auto,q_auto/v1/${fullPublicId}.png`,
        width: 800,
        height: 800,
        bytes: input.bytes.byteLength,
        format: 'png',
        mimeType: 'image/png',
      });
    },
    destroyImage(input) {
      return Promise.resolve({
        publicId: input.publicId,
        outcome: 'deleted',
      });
    },
  };
}

async function createVerifiedCustomer(options: {
  name: string;
  email: string;
  phone: string;
}): Promise<string> {
  await registerCustomer(
    {
      name: options.name,
      email: options.email,
      password: 'CustomerPassword123',
    },
    makeIdentityCtx({ dispatchNow: true }),
  );
  const emailToken = extractTokenFromLastEmail();
  await verifyEmailByToken({ token: emailToken }, makeIdentityCtx());

  const userDoc = await UserModel.findOne({ normalizedEmail: options.email.toLowerCase() })
    .lean()
    .exec();
  if (!userDoc) {
    throw new Error(`Expected user ${options.email} to exist`);
  }
  const userId = userDoc._id.toHexString();
  await updateOwnProfile(
    userId,
    { phone: options.phone, expectedVersion: userDoc.version },
    makeIdentityCtx(),
  );
  await sendPhoneVerificationCode(userId, makeIdentityCtx());
  const otpCode = extractOtpFromLastSms();
  await verifyPhoneCode(userId, { code: otpCode }, makeIdentityCtx());
  return userId;
}

describeLiveReplicaSet(
  'Stage 07 Checkout, Reservations & COD Order Creation (Live Replica Set)',
  () => {
    let adminUserId = '';
    let customerAId = '';
    let customerBId = '';
    let productTomatoId = '';
    let productMilkId = '';
    const allHours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      day,
      startMinute: 0,
      endMinute: 1440,
    }));

    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI, 5000);
      await runAllMigrations();
    });

    beforeEach(async () => {
      clearCapturedAccountMessages();
      await Promise.all([
        UserModel.deleteMany({}).exec(),
        UserSessionModel.deleteMany({}).exec(),
        StoreSettingsModel.deleteMany({}).exec(),
        AuditLogModel.deleteMany({}).exec(),
        EventOutboxModel.deleteMany({}).exec(),
        OperationJobModel.deleteMany({}).exec(),
        CategoryModel.deleteMany({}).exec(),
        GroceryItemModel.deleteMany({}).exec(),
        InventoryMovementModel.deleteMany({}).exec(),
        OrderModel.deleteMany({}).exec(),
        OrderStatusHistoryModel.deleteMany({}).exec(),
        InventoryReservationModel.deleteMany({}).exec(),
        PaymentAttemptModel.deleteMany({}).exec(),
      ]);

      await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
      const adminBoot = await bootstrapInitialAdmin({
        name: 'Checkout Admin',
        email: 'checkout-admin@quickcart.test',
        password: 'AdminPassword123',
        phone: '+919876543210',
        config: TEST_IDENTITY_CONFIG,
        correlationId: resolveCorrelationId(undefined),
      });
      adminUserId = adminBoot.userId;

      const currentSettings = await StoreSettingsModel.findOne({ storeKey: 'default' })
        .lean()
        .exec();
      await updateAdminStoreSettings(
        adminUserId,
        {
          location: { type: 'Point', coordinates: [77.5946, 12.9716] },
          deliveryRadiusMeters: 5000,
          isOrderingEnabled: true,
          businessHours: allHours,
          minimumSubtotalMinor: 10000,
          deliveryFeeMinor: 3500,
          freeDeliveryThresholdMinor: 50000,
          enabledPaymentMethods: ['cod'],
          reservationMinutes: 15,
          expectedVersion: currentSettings?.version ?? 0,
        },
        {
          config: {},
          correlationId: resolveCorrelationId(undefined),
          now: new Date('2026-12-08T08:00:00.000Z'),
        },
      );

      const transport = createMockCloudinaryTransport();
      const cat = await createAdminCategory(
        adminUserId,
        { name: 'Fresh Produce', sortOrder: 1 },
        {
          correlationId: resolveCorrelationId(undefined),
          now: new Date('2026-12-08T08:00:00.000Z'),
        },
      );

      const upload1 = await uploadValidatedMedia(
        {
          actorId: adminUserId,
          purpose: 'product',
          bytes: VALID_PNG_BYTES,
          declaredMimeType: 'image/png',
        },
        {
          cloudinary: TEST_CLOUDINARY_CONFIG,
          uploadRefHmacKey: TEST_HMAC_KEY,
          correlationId: resolveCorrelationId(undefined),
          transport,
        },
      );
      const upload2 = await uploadValidatedMedia(
        {
          actorId: adminUserId,
          purpose: 'product',
          bytes: VALID_PNG_BYTES,
          declaredMimeType: 'image/png',
        },
        {
          cloudinary: TEST_CLOUDINARY_CONFIG,
          uploadRefHmacKey: TEST_HMAC_KEY,
          correlationId: resolveCorrelationId(undefined),
          transport,
        },
      );

      const tomato = await createAdminProduct(
        adminUserId,
        {
          sku: 'VEG-TOM-500G',
          name: 'Vine Tomatoes',
          categoryId: cat.id,
          unit: '500 g',
          priceMinor: 12000,
          initialOnHand: 5,
          lowStockThreshold: 2,
          imageUploadRef: upload1.uploadRef,
        },
        {
          correlationId: resolveCorrelationId(undefined),
          uploadRefHmacKey: TEST_HMAC_KEY,
          idempotencyKey: 's07-seed-tomato-0001',
        },
      );
      productTomatoId = tomato.product.id;

      const milk = await createAdminProduct(
        adminUserId,
        {
          sku: 'DAIRY-MILK-1L',
          name: 'Farm Whole Milk',
          categoryId: cat.id,
          unit: '1 L',
          priceMinor: 8000,
          initialOnHand: 1,
          lowStockThreshold: 1,
          imageUploadRef: upload2.uploadRef,
        },
        {
          correlationId: resolveCorrelationId(undefined),
          uploadRefHmacKey: TEST_HMAC_KEY,
          idempotencyKey: 's07-seed-milk-00001',
        },
      );
      productMilkId = milk.product.id;

      customerAId = await createVerifiedCustomer({
        name: 'Customer Alpha',
        email: 'alpha.s07@quickcart.test',
        phone: '+919800000001',
      });
      customerBId = await createVerifiedCustomer({
        name: 'Customer Beta',
        email: 'beta.s07@quickcart.test',
        phone: '+919800000002',
      });
    });

    afterAll(async () => {
      await disconnectFromDatabase().catch(() => undefined);
    });

    it('creates an authoritative COD order with reservation, ledger, timeline, audit, and PII-free outbox, and preserves idempotent replay even past quote expiry', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: productTomatoId, quantity: 2 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'cod',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, quoteTtlSeconds: 300, now },
      );

      expect(quote.pricing.subtotalMinor).toBe(24000);
      expect(quote.pricing.deliveryFeeMinor).toBe(3500);
      expect(quote.pricing.taxMinor).toBe(0);
      expect(quote.pricing.totalMinor).toBe(27500);

      const submitPayload = toOrderSubmitInputFromQuote(quote);
      const key = 'ord-idem-alpha-0001';

      const first = await createCodOrder(customerAId, submitPayload, {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: key,
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        now,
      });
      expect(first.replayed).toBe(false);
      expect(first.result.order.orderStatus).toBe('Pending');
      expect(first.result.order.paymentMethod).toBe('cod');
      expect(first.result.order.paymentStatus).toBe('Pending');
      expect(first.result.payment.checkoutUrl).toBeNull();
      expect(first.result.order.reservation.status).toBe('Active');
      expect(first.result.order.timeline).toHaveLength(1);

      const tomatoDocAfter = await GroceryItemModel.findById(productTomatoId).lean().exec();
      expect(tomatoDocAfter?.onHand).toBe(5);
      expect(tomatoDocAfter?.reserved).toBe(2);

      const reserveMove = await InventoryMovementModel.findOne({
        orderId: new Types.ObjectId(first.result.order.id),
        type: 'Reserve',
      })
        .lean()
        .exec();
      expect(reserveMove?.onHandDelta).toBe(0);
      expect(reserveMove?.reservedDelta).toBe(2);

      const outboxEvent = await EventOutboxModel.findOne({
        aggregateId: first.result.order.id,
        eventType: 'orders.created',
      })
        .lean()
        .exec();
      expect(outboxEvent).toBeDefined();
      expect(JSON.stringify(outboxEvent?.payload ?? {})).not.toContain('Residency Road');
      expect(JSON.stringify(outboxEvent?.payload ?? {})).not.toContain('+919800000001');

      // Exact retry AFTER quote validUntil expires STILL replays HTTP 200 equivalent without duplicate reservations
      const lateRetry = await createCodOrder(customerAId, submitPayload, {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: key,
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        now: new Date(now.getTime() + 10 * 60_000),
      });
      expect(lateRetry.replayed).toBe(true);
      expect(lateRetry.result.order.id).toBe(first.result.order.id);
      expect((await GroceryItemModel.findById(productTomatoId).lean().exec())?.reserved).toBe(2);

      // Same key + modified quantity fails with 409 IDEMPOTENCY_CONFLICT
      await expect(
        createCodOrder(
          customerAId,
          {
            ...submitPayload,
            items: [{ productId: productTomatoId, quantity: 3 }],
          },
          {
            correlationId: resolveCorrelationId(undefined),
            idempotencyKey: key,
            checkoutQuoteHmacKey: TEST_HMAC_KEY,
            now,
          },
        ),
      ).rejects.toMatchObject({ httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' });
    });

    it('allows only one winner when two customers concurrently race for the last unit and rolls back multi-line partial stock failure', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      // Milk has onHand=1; combine with 1 tomato so minimumSubtotal (10000) is satisfied (12000 + 8000 = 20000)
      const [quoteA, quoteB] = await Promise.all([
        quoteCheckout(
          customerAId,
          {
            items: [
              { productId: productTomatoId, quantity: 1 },
              { productId: productMilkId, quantity: 1 },
            ],
            deliveryAddress: DELIVERY_ADDRESS,
            deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
            contactPhone: '+919800000001',
            paymentMethod: 'cod',
          },
          { checkoutQuoteHmacKey: TEST_HMAC_KEY, now },
        ),
        quoteCheckout(
          customerBId,
          {
            items: [
              { productId: productTomatoId, quantity: 1 },
              { productId: productMilkId, quantity: 1 },
            ],
            deliveryAddress: DELIVERY_ADDRESS,
            deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
            contactPhone: '+919800000002',
            paymentMethod: 'cod',
          },
          { checkoutQuoteHmacKey: TEST_HMAC_KEY, now },
        ),
      ]);

      const [resA, resB] = await Promise.allSettled([
        createCodOrder(customerAId, toOrderSubmitInputFromQuote(quoteA), {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'race-winner-alpha-01',
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          now,
        }),
        createCodOrder(customerBId, toOrderSubmitInputFromQuote(quoteB), {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'race-winner-beta-001',
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          now,
        }),
      ]);

      const wins = [resA, resB].filter((r) => r.status === 'fulfilled');
      const losses = [resA, resB].filter((r) => r.status === 'rejected');
      expect(wins).toHaveLength(1);
      expect(losses).toHaveLength(1);
      expect(losses[0]?.reason).toMatchObject({ httpStatus: 409, code: 'STOCK_CONFLICT' });

      const finalMilk = await GroceryItemModel.findById(productMilkId).lean().exec();
      const finalTomato = await GroceryItemModel.findById(productTomatoId).lean().exec();
      expect(finalMilk?.onHand).toBe(1);
      expect(finalMilk?.reserved).toBe(1);
      // Loser's tomato reservation must ALSO have rolled back cleanly (only 1 unit reserved by the winner)
      expect(finalTomato?.reserved).toBe(1);
      expect(await OrderModel.countDocuments({}).exec()).toBe(1);
    });

    it('rejects stale prices (QUOTE_CHANGED), expired validUntil (QUOTE_EXPIRED), enforces owner-only receipt access, and preserves receipt snapshot across catalog edits', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: productTomatoId, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'cod',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, quoteTtlSeconds: 120, now },
      );
      const submitPayload = toOrderSubmitInputFromQuote(quote);

      // Expired quote check
      await expect(
        createCodOrder(customerAId, submitPayload, {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'expired-quote-key-01',
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          now: new Date(now.getTime() + 121_000),
        }),
      ).rejects.toMatchObject({ httpStatus: 409, code: 'QUOTE_EXPIRED' });

      // Price edited after quote -> QUOTE_CHANGED
      await updateAdminProduct(
        adminUserId,
        productTomatoId,
        { priceMinor: 14500, expectedVersion: 0 },
        { correlationId: resolveCorrelationId(undefined), uploadRefHmacKey: TEST_HMAC_KEY },
      );

      await expect(
        createCodOrder(customerAId, submitPayload, {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'price-changed-key-01',
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          now,
        }),
      ).rejects.toMatchObject({ httpStatus: 409, code: 'QUOTE_CHANGED' });

      // Re-quote and place order, then verify receipt immutability & cross-customer 404
      const freshQuote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: productTomatoId, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'cod',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, now },
      );
      const placed = await createCodOrder(customerAId, toOrderSubmitInputFromQuote(freshQuote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 'fresh-order-key-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        now,
      });

      // Cross-customer access returns 404 NOT_FOUND
      await expect(
        getCustomerOrderDetailService(customerBId, placed.result.order.id),
      ).rejects.toMatchObject({ httpStatus: 404, code: 'NOT_FOUND' });

      // Admin renames and reprices product after order placement -> receipt keeps 14500 & 'Vine Tomatoes'
      await updateAdminProduct(
        adminUserId,
        productTomatoId,
        { name: 'Heirloom Tomatoes', priceMinor: 25000, expectedVersion: 2 },
        { correlationId: resolveCorrelationId(undefined), uploadRefHmacKey: TEST_HMAC_KEY },
      );

      const receipt = await getCustomerOrderDetailService(customerAId, placed.result.order.id);
      expect(receipt.items[0]?.name).toBe('Vine Tomatoes');
      expect(receipt.items[0]?.unitPriceMinor).toBe(14500);

      const listA = await listCustomerOrdersService(customerAId, { orderStatus: 'Pending' });
      const listB = await listCustomerOrdersService(customerBId, {});
      expect(listA.items).toHaveLength(1);
      expect(listB.items).toHaveLength(0);
    });

    it('rolls back completely on injected transaction failure and runs idempotent reservation expiry without mutating onHand', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: productTomatoId, quantity: 2 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'cod',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, now },
      );
      const submitPayload = toOrderSubmitInputFromQuote(quote);

      // Inject fault before commit -> full rollback
      await expect(
        createCodOrder(
          customerAId,
          submitPayload,
          {
            correlationId: resolveCorrelationId(undefined),
            idempotencyKey: 'fault-rollback-key-01',
            checkoutQuoteHmacKey: TEST_HMAC_KEY,
            now,
          },
          {
            beforeTransactionCommit: () =>
              Promise.reject(new Error('Injected abort before commit')),
          },
        ),
      ).rejects.toThrow(/Injected abort before commit/);

      expect((await GroceryItemModel.findById(productTomatoId).lean().exec())?.reserved).toBe(0);
      expect(await OrderModel.countDocuments({}).exec()).toBe(0);
      expect(await InventoryReservationModel.countDocuments({}).exec()).toBe(0);

      // Place valid order then run two concurrent expiry sweeps past reservationExpiresAt (15m)
      const placed = await createCodOrder(customerAId, submitPayload, {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 'expiry-sweep-key-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        now,
      });
      expect((await GroceryItemModel.findById(productTomatoId).lean().exec())?.reserved).toBe(2);

      const afterExpiry = new Date(now.getTime() + 16 * 60_000);
      const [sweep1, sweep2] = await Promise.all([
        expireDueReservations({ now: afterExpiry, limit: 20 }),
        expireDueReservations({ now: afterExpiry, limit: 20 }),
      ]);

      expect(sweep1.released + sweep2.released).toBe(1);

      const finalTomato = await GroceryItemModel.findById(productTomatoId).lean().exec();
      expect(finalTomato?.onHand).toBe(5);
      expect(finalTomato?.reserved).toBe(0);

      const updatedReceipt = await getCustomerOrderDetailService(
        customerAId,
        placed.result.order.id,
      );
      expect(updatedReceipt.orderStatus).toBe('Cancelled');
      expect(updatedReceipt.reservation.status).toBe('Released');
      expect(updatedReceipt.payment.attemptStatus).toBe('Expired');
      expect(updatedReceipt.timeline.map((t) => t.toStatus)).toEqual(['Pending', 'Cancelled']);

      const releaseMovements = await InventoryMovementModel.countDocuments({
        orderId: new Types.ObjectId(placed.result.order.id),
        type: 'Release',
      }).exec();
      expect(releaseMovements).toBe(1);
    });
  },
);
