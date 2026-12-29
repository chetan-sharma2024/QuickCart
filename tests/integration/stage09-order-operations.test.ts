import crypto from 'node:crypto';
import { Types } from 'mongoose';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveCorrelationId,
  toOrderSubmitInputFromQuote,
  type DeliveryAddress,
} from '@quickcart/contracts';
import {
  bootstrapInitialAdmin,
  cancelAdminOrderService,
  cancelCustomerOrderService,
  confirmAdminOrderService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  createStripeCheckoutSessionForAttempt,
  expireDueReservations,
  getAdminOrderDetailService,
  getCustomerOrderDetailService,
  ingestStripeWebhookService,
  listAdminOrdersService,
  prepareAdminOrderService,
  processNextWebhookEvent,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  runRefundSubmitJob,
  sendPhoneVerificationCode,
  updateAdminStoreSettings,
  updateOwnProfile,
  uploadValidatedMedia,
  verifyEmailByToken,
  verifyPhoneCode,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
} from '@quickcart/domain';
import {
  StripeGatewayError,
  clearCapturedAccountMessages,
  extractAllowlistedWebhookSummary,
  getCapturedAccountMessages,
  type CloudinaryMediaConfig,
  type CloudinaryMediaTransport,
  type CreateStripeCheckoutSessionInput,
  type CreateStripeRefundInput,
  type StripePaymentTransport,
  type VerifiedStripeCheckoutSession,
  type VerifiedStripePaymentIntent,
  type VerifiedStripeRefund,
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
  RefundModel,
  StoreSettingsModel,
  UserModel,
  UserSessionModel,
  WebhookEventModel,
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

const TEST_HMAC_KEY = 'stage09-test-hmac-key-material-32chars';
const TEST_WEBHOOK_SECRET = ['whsec', 'stage09', 'test', 'secret', '0123456789'].join('_');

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

class InMemoryStripeGateway implements StripePaymentTransport {
  public sessions = new Map<string, VerifiedStripeCheckoutSession>();
  public sessionsByIdemKey = new Map<string, VerifiedStripeCheckoutSession>();
  public paymentIntents = new Map<string, VerifiedStripePaymentIntent>();
  public refunds = new Map<string, VerifiedStripeRefund>();
  public refundsByIdemKey = new Map<string, VerifiedStripeRefund>();
  private seq = 100;
  private readonly verifierStripe = new Stripe(
    ['sk', 'test', 'stage09verifier0123456789'].join('_'),
    {
      apiVersion: '2026-11-18.endive',
    },
  );

  public isApiConfigured(): boolean {
    return true;
  }

  public isWebhookConfigured(): boolean {
    return true;
  }

  public createCheckoutSession(
    input: CreateStripeCheckoutSessionInput,
  ): Promise<VerifiedStripeCheckoutSession> {
    const existing = this.sessionsByIdemKey.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }

    const nextSeq = ++this.seq;
    const sessionId = `cs_test_s09_${nextSeq}`;
    const piId = `pi_test_s09_${nextSeq}`;
    const metadata: Record<string, string> = {
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      paymentAttemptId: input.paymentAttemptId,
      attemptNumber: String(input.attemptNumber),
      customerId: input.customerId,
    };

    const createdSession: VerifiedStripeCheckoutSession = {
      id: sessionId,
      url: `https://checkout.stripe.com/c/pay/${sessionId}`,
      status: 'open',
      paymentStatus: 'unpaid',
      paymentIntentId: piId,
      paymentIntentStatus: 'requires_payment_method',
      chargeId: null,
      amountTotal: input.totalMinor,
      currency: input.currency,
      livemode: false,
      expiresAtUnixSec: Math.max(input.expiresAtUnixSec, Math.floor(Date.now() / 1000) + 1800),
      metadata,
    };

    this.sessions.set(sessionId, createdSession);
    this.sessionsByIdemKey.set(input.idempotencyKey, createdSession);
    this.paymentIntents.set(piId, {
      id: piId,
      status: 'requires_payment_method',
      amount: input.totalMinor,
      amountReceived: 0,
      currency: input.currency,
      latestChargeId: null,
      livemode: false,
      metadata,
    });

    return Promise.resolve(createdSession);
  }

  public retrieveCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession> {
    const found = this.sessions.get(sessionId);
    if (!found) {
      return Promise.reject(
        new StripeGatewayError({
          code: 'PROVIDER_REJECTED',
          message: `Unknown Stripe session ${sessionId}`,
          retryable: false,
        }),
      );
    }
    return Promise.resolve(found);
  }

  public expireCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession> {
    const found = this.sessions.get(sessionId);
    if (!found) {
      return Promise.reject(
        new StripeGatewayError({
          code: 'PROVIDER_REJECTED',
          message: `Unknown Stripe session ${sessionId}`,
          retryable: false,
        }),
      );
    }
    const expired: VerifiedStripeCheckoutSession = {
      ...found,
      status: found.paymentStatus === 'paid' ? found.status : 'expired',
    };
    this.sessions.set(sessionId, expired);
    return Promise.resolve(expired);
  }

  public retrievePaymentIntent(paymentIntentId: string): Promise<VerifiedStripePaymentIntent> {
    const found = this.paymentIntents.get(paymentIntentId);
    if (!found) {
      return Promise.reject(
        new StripeGatewayError({
          code: 'PROVIDER_REJECTED',
          message: `Unknown Stripe PaymentIntent ${paymentIntentId}`,
          retryable: false,
        }),
      );
    }
    return Promise.resolve(found);
  }

  public markSessionPaid(sessionId: string): VerifiedStripeCheckoutSession {
    const current = this.sessions.get(sessionId);
    if (!current) {
      throw new Error(`Missing test session ${sessionId}`);
    }
    const chargeId = `ch_test_${sessionId}`;
    const updated: VerifiedStripeCheckoutSession = {
      ...current,
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentStatus: 'succeeded',
      chargeId,
    };
    this.sessions.set(sessionId, updated);
    if (updated.paymentIntentId) {
      const pi = this.paymentIntents.get(updated.paymentIntentId);
      if (pi) {
        this.paymentIntents.set(updated.paymentIntentId, {
          ...pi,
          status: 'succeeded',
          amountReceived: updated.amountTotal ?? pi.amount,
          currency: updated.currency ?? pi.currency,
          latestChargeId: chargeId,
        });
      }
    }
    return updated;
  }

  public createRefund(input: CreateStripeRefundInput): Promise<VerifiedStripeRefund> {
    const existing = this.refundsByIdemKey.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }
    const nextSeq = ++this.seq;
    const refundId = `re_test_s09_${nextSeq}`;
    const refund: VerifiedStripeRefund = {
      id: refundId,
      status: 'succeeded',
      amount: input.amountMinor,
      currency: 'INR',
      paymentIntentId: input.paymentIntentId ?? null,
      chargeId: input.chargeId ?? null,
      failureReason: null,
      livemode: false,
      metadata: input.metadata,
    };
    this.refunds.set(refundId, refund);
    this.refundsByIdemKey.set(input.idempotencyKey, refund);
    return Promise.resolve(refund);
  }

  public retrieveRefund(refundId: string): Promise<VerifiedStripeRefund> {
    const found = this.refunds.get(refundId);
    if (!found) {
      return Promise.reject(
        new StripeGatewayError({
          code: 'PROVIDER_REJECTED',
          message: `Unknown Stripe refund ${refundId}`,
          retryable: false,
        }),
      );
    }
    return Promise.resolve(found);
  }

  public buildSignedSessionEvent(params: {
    eventId: string;
    eventType: 'checkout.session.completed' | 'checkout.session.expired';
    sessionId: string;
  }): { rawBody: string; signatureHeader: string } {
    const sess = this.sessions.get(params.sessionId);
    if (!sess) {
      throw new Error(`Missing session ${params.sessionId}`);
    }
    const rawBody = JSON.stringify({
      id: params.eventId,
      object: 'event',
      api_version: '2026-11-18.endive',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: params.eventType,
      data: {
        object: {
          id: sess.id,
          object: 'checkout.session',
          payment_intent: sess.paymentIntentId,
          amount_total: sess.amountTotal,
          currency: (sess.currency ?? 'INR').toLowerCase(),
          payment_status: sess.paymentStatus,
          status: sess.status,
          metadata: sess.metadata,
        },
      },
    });
    const signatureHeader = this.verifierStripe.webhooks.generateTestHeaderString({
      payload: rawBody,
      secret: TEST_WEBHOOK_SECRET,
    });
    return { rawBody, signatureHeader };
  }

  public verifyWebhookEvent(rawBody: Uint8Array | string, signatureHeader: string) {
    const rawBuffer =
      typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
    const payloadDigest = crypto.createHash('sha256').update(rawBuffer).digest('hex');
    let event: Stripe.Event;
    try {
      event = this.verifierStripe.webhooks.constructEvent(
        rawBuffer,
        signatureHeader,
        TEST_WEBHOOK_SECRET,
      );
    } catch {
      throw new StripeGatewayError({
        code: 'INVALID_SIGNATURE',
        message: 'Stripe webhook signature verification failed.',
        retryable: false,
      });
    }
    return extractAllowlistedWebhookSummary(event, payloadDigest);
  }
}

function makeFakeCloudinaryTransport(): CloudinaryMediaTransport {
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

function makeIdentityContext(correlationSuffix: string): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(`corr-stage09-${correlationSuffix}`),
    clientIp: '127.0.0.1',
    dispatchNow: true,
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

async function clearAllStage09Collections(): Promise<void> {
  await Promise.all([
    AuditLogModel.deleteMany({}).exec(),
    CategoryModel.deleteMany({}).exec(),
    EventOutboxModel.deleteMany({}).exec(),
    GroceryItemModel.deleteMany({}).exec(),
    InventoryMovementModel.deleteMany({}).exec(),
    InventoryReservationModel.deleteMany({}).exec(),
    OperationJobModel.deleteMany({}).exec(),
    OrderModel.deleteMany({}).exec(),
    OrderStatusHistoryModel.deleteMany({}).exec(),
    PaymentAttemptModel.deleteMany({}).exec(),
    RefundModel.deleteMany({}).exec(),
    StoreSettingsModel.deleteMany({}).exec(),
    UserModel.deleteMany({}).exec(),
    UserSessionModel.deleteMany({}).exec(),
    WebhookEventModel.deleteMany({}).exec(),
  ]);
  clearCapturedAccountMessages();
}

async function createVerifiedAdminAndStore(suffix: string) {
  await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  const adminRes = await bootstrapInitialAdmin({
    name: 'Stage09 Admin',
    email: `admin-s09-${suffix}@quickcart.local`,
    password: 'AdminPassword123!',
    phone: '+919876543210',
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(`corr-admin-${suffix}`),
  });
  const current = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean().exec();
  if (!current) {
    throw new Error('Default store settings missing after seed.');
  }
  await updateAdminStoreSettings(
    adminRes.userId,
    {
      name: 'QuickCart Bengaluru Store',
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      deliveryRadiusMeters: 5000,
      isOrderingEnabled: true,
      businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        day,
        startMinute: 0,
        endMinute: 1440,
      })),
      minimumSubtotalMinor: 10000,
      deliveryFeeMinor: 3500,
      freeDeliveryThresholdMinor: 50000,
      enabledPaymentMethods: ['cod', 'stripe'],
      courierPayoutMinor: 4000,
      reservationMinutes: 15,
      offerMinutes: 2,
      staleLocationSeconds: 60,
      expectedVersion: current.version,
    },
    {
      config: {
        stripeSecretKey: ['sk', 'test', 'stage09admin0123456'].join('_'),
        stripeWebhookSecret: TEST_WEBHOOK_SECRET,
      },
      correlationId: resolveCorrelationId(`corr-settings-${suffix}`),
    },
  );
  return adminRes.userId;
}

async function createVerifiedCustomer(suffix: string, phone = '+919876543210') {
  const email = `cust-s09-${suffix}@example.com`;
  await registerCustomer(
    {
      name: `Customer ${suffix}`,
      email,
      password: 'CustomerPass123!',
    },
    makeIdentityContext(`reg-${suffix}`),
  );
  await verifyEmailByToken(
    { token: extractTokenFromLastEmail() },
    makeIdentityContext(`verify-email-${suffix}`),
  );
  const userDoc = await UserModel.findOne({ normalizedEmail: email.toLowerCase() }).lean().exec();
  if (!userDoc) {
    throw new Error(`Expected customer ${email} to exist.`);
  }
  const userId = userDoc._id.toHexString();
  await updateOwnProfile(
    userId,
    {
      name: `Customer ${suffix}`,
      phone,
      expectedVersion: userDoc.version,
    },
    makeIdentityContext(`profile-${suffix}`),
  );
  await sendPhoneVerificationCode(userId, makeIdentityContext(`otp-send-${suffix}`));
  await verifyPhoneCode(
    userId,
    { code: extractOtpFromLastSms() },
    makeIdentityContext(`otp-verify-${suffix}`),
  );
  return userId;
}

async function seedCategoryAndProduct(
  adminId: string,
  suffix: string,
  stockOnHand = 10,
  priceMinor = 15000,
) {
  const cat = await createAdminCategory(
    adminId,
    { name: `Fresh Dairy ${suffix}`, sortOrder: 1 },
    {
      correlationId: resolveCorrelationId(`corr-cat-${suffix}`),
    },
  );
  const media = await uploadValidatedMedia(
    {
      actorId: adminId,
      purpose: 'product',
      bytes: VALID_PNG_BYTES,
      declaredMimeType: 'image/png',
    },
    {
      cloudinary: TEST_CLOUDINARY_CONFIG,
      uploadRefHmacKey: TEST_HMAC_KEY,
      transport: makeFakeCloudinaryTransport(),
      correlationId: resolveCorrelationId(`corr-media-${suffix}`),
    },
  );
  const prod = await createAdminProduct(
    adminId,
    {
      sku: `SKU-S09-${suffix.toUpperCase()}`,
      name: `Organic Milk ${suffix}`,
      description: 'Farm fresh organic milk 1L pack.',
      categoryId: cat.id,
      unit: '1 L',
      priceMinor,
      imageUploadRef: media.uploadRef,
      initialOnHand: stockOnHand,
      isActive: true,
    },
    {
      correlationId: resolveCorrelationId(`corr-prod-${suffix}`),
      uploadRefHmacKey: TEST_HMAC_KEY,
      idempotencyKey: `idem-prod-${suffix}-0001`,
    },
  );
  return prod.product.id;
}

describeLiveReplicaSet(
  'Stage 09 Order Operations and Cancellation (Live MongoDB Replica Set)',
  () => {
    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI);
      await runAllMigrations();
    });

    afterAll(async () => {
      await clearAllStage09Collections();
      await disconnectFromDatabase();
    });

    beforeEach(async () => {
      await clearAllStage09Collections();
    });

    it('TC-043/044/045 & TC-041/042: admin confirms COD, prepares, marks ready, searches & inspects detail', async () => {
      const adminId = await createVerifiedAdminAndStore('flow');
      const customerId = await createVerifiedCustomer('flow', '+919876543211');
      const productId = await seedCategoryAndProduct(adminId, 'flow', 5, 16000);

      const quote = await quoteCheckout(
        customerId,
        {
          items: [{ productId, quantity: 2 }],
          paymentMethod: 'cod',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543211',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY },
      );

      const created = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId('corr-s09-place'),
        idempotencyKey: 'idem-s09-place-order-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
      });
      const orderId = created.result.order.id;

      const beforeConfirmItem = await GroceryItemModel.findById(productId).lean();
      expect(beforeConfirmItem?.onHand).toBe(5);
      expect(beforeConfirmItem?.reserved).toBe(2);

      await expect(
        prepareAdminOrderService(
          adminId,
          orderId,
          { expectedVersion: 0 },
          {
            correlationId: resolveCorrelationId('corr-prep-early'),
            idempotencyKey: 'idem-s09-prep-early-001',
          },
        ),
      ).rejects.toMatchObject({ code: 'INVALID_TRANSITION', httpStatus: 409 });

      await expect(
        confirmAdminOrderService(
          adminId,
          orderId,
          { expectedVersion: 9 },
          {
            correlationId: resolveCorrelationId('corr-confirm-stale'),
            idempotencyKey: 'idem-s09-confirm-stale-001',
          },
        ),
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', httpStatus: 409 });

      const confirmed = await confirmAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 0 },
        {
          correlationId: resolveCorrelationId('corr-confirm-ok'),
          idempotencyKey: 'idem-s09-confirm-ok-001',
        },
      );
      expect(confirmed.result.order.orderStatus).toBe('Confirmed');
      expect(confirmed.result.order.version).toBe(1);

      const afterConfirmItem = await GroceryItemModel.findById(productId).lean();
      expect(afterConfirmItem?.onHand).toBe(3);
      expect(afterConfirmItem?.reserved).toBe(0);

      const prepared = await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 1 },
        {
          correlationId: resolveCorrelationId('corr-prepare-ok'),
          idempotencyKey: 'idem-s09-prepare-ok-001',
        },
      );
      expect(prepared.result.order.orderStatus).toBe('Preparing');
      expect(prepared.result.order.version).toBe(2);

      const preparedReplay = await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 1 },
        {
          correlationId: resolveCorrelationId('corr-prepare-replay'),
          idempotencyKey: 'idem-s09-prepare-ok-001',
        },
      );
      expect(preparedReplay.replayed).toBe(true);
      expect(preparedReplay.result.order.version).toBe(2);

      const ready = await readyAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 2 },
        {
          correlationId: resolveCorrelationId('corr-ready-ok'),
          idempotencyKey: 'idem-s09-ready-ok-001',
        },
      );
      expect(ready.result.order.orderStatus).toBe('ReadyForPickup');
      expect(ready.result.order.version).toBe(3);

      const listRes = await listAdminOrdersService(adminId, {
        q: created.result.order.orderNumber,
        orderStatus: 'ReadyForPickup',
      });
      expect(listRes.items.length).toBe(1);
      expect(listRes.items[0]?.id).toBe(orderId);

      await expect(
        listAdminOrdersService(adminId, { from: '2026-12-10', to: '2026-12-01' }),
      ).rejects.toMatchObject({ code: 'FILTER_INVALID', httpStatus: 400 });

      const bundle = await getAdminOrderDetailService(adminId, orderId);
      expect(bundle.assignments).toEqual([]);
      expect(bundle.order.orderStatus).toBe('ReadyForPickup');
      expect(bundle.order.payment.checkoutUrl).toBeNull();
      expect(bundle.allowedActions.canCancel).toBe(true);
      expect(bundle.allowedActions.canReady).toBe(false);

      await expect(
        getAdminOrderDetailService(adminId, new Types.ObjectId().toHexString()),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', httpStatus: 404 });
    });

    it('TC-037: customer cancellation releases reserved stock, guards cross-customer & Assigned, and enforces K,V', async () => {
      const adminId = await createVerifiedAdminAndStore('custcancel');
      const c1 = await createVerifiedCustomer('c1', '+919876543212');
      const c2 = await createVerifiedCustomer('c2', '+919876543213');
      const productId = await seedCategoryAndProduct(adminId, 'custcancel', 4, 14000);

      const quote = await quoteCheckout(
        c1,
        {
          items: [{ productId, quantity: 3 }],
          paymentMethod: 'cod',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543212',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY },
      );

      const created = await createCheckoutOrder(c1, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId('corr-c1-order'),
        idempotencyKey: 'idem-c1-place-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
      });
      const orderId = created.result.order.id;

      await expect(
        cancelCustomerOrderService(
          c2,
          orderId,
          { expectedVersion: 0, reason: 'Not mine' },
          {
            correlationId: resolveCorrelationId('corr-c2-cancel'),
            idempotencyKey: 'idem-c2-cancel-0001',
          },
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', httpStatus: 404 });

      const cancelled = await cancelCustomerOrderService(
        c1,
        orderId,
        { expectedVersion: 0, reason: 'Changed my mind' },
        {
          correlationId: resolveCorrelationId('corr-c1-cancel'),
          idempotencyKey: 'idem-c1-cancel-0001',
        },
      );
      expect(cancelled.result.order.orderStatus).toBe('Cancelled');
      expect(cancelled.result.order.version).toBe(1);

      const item = await GroceryItemModel.findById(productId).lean();
      expect(item?.onHand).toBe(4);
      expect(item?.reserved).toBe(0);

      const replay = await cancelCustomerOrderService(
        c1,
        orderId,
        { expectedVersion: 0, reason: 'Changed my mind' },
        {
          correlationId: resolveCorrelationId('corr-c1-cancel-replay'),
          idempotencyKey: 'idem-c1-cancel-0001',
        },
      );
      expect(replay.replayed).toBe(true);
      expect(replay.result.order.orderStatus).toBe('Cancelled');

      await expect(
        cancelCustomerOrderService(
          c1,
          orderId,
          { expectedVersion: 0, reason: 'Different reason' },
          {
            correlationId: resolveCorrelationId('corr-c1-cancel-conflict'),
            idempotencyKey: 'idem-c1-cancel-0001',
          },
        ),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409 });

      const quote2 = await quoteCheckout(
        c1,
        {
          items: [{ productId, quantity: 1 }],
          paymentMethod: 'cod',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543212',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY },
      );
      const created2 = await createCheckoutOrder(c1, toOrderSubmitInputFromQuote(quote2), {
        correlationId: resolveCorrelationId('corr-c1-order-2'),
        idempotencyKey: 'idem-c1-place-0002',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
      });
      await OrderModel.updateOne(
        { _id: new Types.ObjectId(created2.result.order.id) },
        {
          $set: {
            orderStatus: 'Assigned',
            deliveryPartnerId: new Types.ObjectId(),
            currentAssignmentId: new Types.ObjectId(),
          },
        },
      );
      await expect(
        cancelCustomerOrderService(
          c1,
          created2.result.order.id,
          { expectedVersion: 0 },
          {
            correlationId: resolveCorrelationId('corr-c1-cancel-assigned'),
            idempotencyKey: 'idem-c1-cancel-assigned-001',
          },
        ),
      ).rejects.toMatchObject({ code: 'CANCELLATION_NOT_ALLOWED', httpStatus: 409 });
    });

    it('PAY-06 & TC-048: Paid Stripe order cancellation returns committed stock, refunds via RefundSubmit, and guards custody/atomic rollback', async () => {
      const gateway = new InMemoryStripeGateway();
      const adminId = await createVerifiedAdminAndStore('stripe');
      const customerId = await createVerifiedCustomer('stripe', '+919876543214');
      const productId = await seedCategoryAndProduct(adminId, 'stripe', 6, 15000);
      const now = new Date();

      const quote = await quoteCheckout(
        customerId,
        {
          items: [{ productId, quantity: 2 }],
          paymentMethod: 'stripe',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543214',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, stripeProviderReady: true, now },
      );

      const placed = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId('corr-s09-stripe-place'),
        idempotencyKey: 'idem-s09-stripe-place-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });
      const orderId = placed.result.order.id;
      const attemptId = placed.result.payment.paymentAttemptId;

      await createStripeCheckoutSessionForAttempt({
        paymentAttemptId: attemptId,
        appOrigin: 'http://localhost:3000',
        gateway,
        now,
      });
      const attemptDoc = await PaymentAttemptModel.findById(attemptId).lean();
      if (!attemptDoc?.stripeSessionId) {
        throw new Error('Expected Stripe session ID on attempt.');
      }

      gateway.markSessionPaid(attemptDoc.stripeSessionId);
      const signedEvt = gateway.buildSignedSessionEvent({
        eventId: `evt_s09_paid_${Date.now()}`,
        eventType: 'checkout.session.completed',
        sessionId: attemptDoc.stripeSessionId,
      });

      await ingestStripeWebhookService({
        rawBody: signedEvt.rawBody,
        signatureHeader: signedEvt.signatureHeader,
        gateway,
        now,
      });
      await processNextWebhookEvent({
        gateway,
        correlationId: resolveCorrelationId('corr-s09-wh-proc'),
        nowFn: () => now,
      });

      const midOrder = await OrderModel.findById(orderId).lean();
      expect(midOrder?.orderStatus).toBe('Confirmed');
      expect(midOrder?.paymentStatus).toBe('Paid');
      const midItem = await GroceryItemModel.findById(productId).lean();
      expect(midItem?.onHand).toBe(4);
      expect(midItem?.reserved).toBe(0);

      await expect(
        cancelAdminOrderService(
          adminId,
          orderId,
          { expectedVersion: midOrder!.version, reason: 'Rollback check' },
          {
            correlationId: resolveCorrelationId('corr-s09-rollback'),
            idempotencyKey: 'idem-s09-rollback-001',
          },
          {
            beforeTransactionCommit: () => Promise.reject(new Error('Simulated commit failure')),
          },
        ),
      ).rejects.toThrow('Simulated commit failure');

      const postRollbackOrder = await OrderModel.findById(orderId).lean();
      expect(postRollbackOrder?.orderStatus).toBe('Confirmed');
      expect(postRollbackOrder?.paymentStatus).toBe('Paid');
      expect(await RefundModel.countDocuments({ orderId: new Types.ObjectId(orderId) })).toBe(0);

      const cancelled = await cancelAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: postRollbackOrder!.version, reason: 'Cold storage outage' },
        {
          correlationId: resolveCorrelationId('corr-s09-admin-cancel'),
          idempotencyKey: 'idem-s09-admin-cancel-001',
        },
      );
      expect(cancelled.result.order.orderStatus).toBe('Cancelled');
      expect(cancelled.result.order.paymentStatus).toBe('RefundPending');
      expect(cancelled.result.refund?.status).toBe('RefundPending');
      expect(cancelled.result.refund?.reasonType).toBe('Cancellation');

      const restoredItem = await GroceryItemModel.findById(productId).lean();
      expect(restoredItem?.onHand).toBe(6);
      expect(restoredItem?.reserved).toBe(0);

      const movements = await InventoryMovementModel.find({
        orderId: new Types.ObjectId(orderId),
      }).lean();
      expect(movements.some((m) => m.type === 'Return' && m.onHandDelta === 2)).toBe(true);

      const refundDoc = await RefundModel.findOne({ orderId: new Types.ObjectId(orderId) }).lean();
      expect(refundDoc).toBeTruthy();
      await runRefundSubmitJob({
        refundId: refundDoc!._id.toHexString(),
        providerOperationVersion: refundDoc!.providerOperationVersion,
        gateway,
        correlationId: resolveCorrelationId('corr-s09-refund-job'),
        now,
      });

      const receiptAfterRefund = await getCustomerOrderDetailService(customerId, orderId);
      expect(receiptAfterRefund.orderStatus).toBe('Cancelled');
      expect(receiptAfterRefund.paymentStatus).toBe('Refunded');

      await OrderModel.updateOne(
        { _id: new Types.ObjectId(orderId) },
        { $set: { orderStatus: 'PickedUp' } },
      );
      await expect(
        cancelAdminOrderService(
          adminId,
          orderId,
          { expectedVersion: receiptAfterRefund.version, reason: 'Custody test' },
          {
            correlationId: resolveCorrelationId('corr-s09-custody'),
            idempotencyKey: 'idem-s09-custody-001',
          },
        ),
      ).rejects.toMatchObject({ code: 'CUSTODY_HELD', httpStatus: 409 });
    });

    it('RACE-05: COD confirm vs reservation expiry leaves stock, reservation, and order consistent', async () => {
      const adminId = await createVerifiedAdminAndStore('race05');
      const customerId = await createVerifiedCustomer('race05', '+919876543215');
      const productId = await seedCategoryAndProduct(adminId, 'race05', 3, 18000);

      const quote = await quoteCheckout(
        customerId,
        {
          items: [{ productId, quantity: 2 }],
          paymentMethod: 'cod',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543215',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY },
      );
      const created = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId('corr-race05-place'),
        idempotencyKey: 'idem-race05-place-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
      });
      const orderId = created.result.order.id;

      const pastExpiry = new Date(Date.now() - 5_000);
      await Promise.all([
        OrderModel.updateOne({ _id: orderId }, { $set: { reservationExpiresAt: pastExpiry } }),
        InventoryReservationModel.updateOne({ orderId }, { $set: { expiresAt: pastExpiry } }),
      ]);

      const [confirmResult, expiryResult] = await Promise.allSettled([
        confirmAdminOrderService(
          adminId,
          orderId,
          { expectedVersion: 0 },
          {
            correlationId: resolveCorrelationId('corr-race05-confirm'),
            idempotencyKey: 'idem-race05-confirm-001',
            now: new Date(pastExpiry.getTime() - 1_000),
          },
        ),
        expireDueReservations({
          now: new Date(),
          correlationId: resolveCorrelationId('corr-race05-expire'),
        }),
      ]);

      expect(expiryResult.status).toBe('fulfilled');

      const finalOrder = await OrderModel.findById(orderId).lean();
      const finalReservation = await InventoryReservationModel.findOne({ orderId }).lean();
      const finalProduct = await GroceryItemModel.findById(productId).lean();

      if (confirmResult.status === 'fulfilled') {
        expect(finalOrder?.orderStatus).toBe('Confirmed');
        expect(finalReservation?.status).toBe('Committed');
        expect(finalProduct?.onHand).toBe(1);
        expect(finalProduct?.reserved).toBe(0);
      } else {
        expect(finalOrder?.orderStatus).toBe('Cancelled');
        expect(finalReservation?.status).toBe('Released');
        expect(finalProduct?.onHand).toBe(3);
        expect(finalProduct?.reserved).toBe(0);
      }
    });
  },
);
