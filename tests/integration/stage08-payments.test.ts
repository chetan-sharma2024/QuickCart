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
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  createStripeCheckoutSessionForAttempt,
  expireDueReservations,
  getCustomerOrderDetailService,
  getOrderPaymentStatusService,
  ingestStripeWebhookService,
  listAdminPaymentsService,
  listAdminRefundsService,
  processNextWebhookEvent,
  quoteCheckout,
  reconcileAdminPaymentService,
  registerCustomer,
  retryAdminRefundService,
  retryOrderPaymentService,
  runPaymentReconcileJob,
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

const TEST_HMAC_KEY = 'stage08-test-hmac-key-material-32chars';
const TEST_WEBHOOK_SECRET = ['whsec', 'stage08', 'test', 'secret', '0123456789'].join('_');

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
  public createSessionCallCount = 0;
  public createRefundCallCount = 0;
  public dropNextCreateSessionResponse = false;
  public nextRefundFailure: {
    code: 'PROVIDER_UNAVAILABLE' | 'PROVIDER_REJECTED';
    retryable: boolean;
    message: string;
  } | null = null;
  private seq = 100;
  private readonly verifierStripe = new Stripe(
    ['sk', 'test', 'stage08verifier0123456789'].join('_'),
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
    this.createSessionCallCount += 1;
    const existing = this.sessionsByIdemKey.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }

    const nextSeq = ++this.seq;
    const sessionId = `cs_test_qc_${nextSeq}`;
    const piId = `pi_test_qc_${nextSeq}`;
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

    if (this.dropNextCreateSessionResponse) {
      this.dropNextCreateSessionResponse = false;
      return Promise.reject(
        new StripeGatewayError({
          code: 'PROVIDER_UNAVAILABLE',
          message: 'Simulated network timeout after Stripe created Checkout Session.',
          retryable: true,
        }),
      );
    }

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

  public createRefund(input: CreateStripeRefundInput): Promise<VerifiedStripeRefund> {
    this.createRefundCallCount += 1;

    if (this.nextRefundFailure) {
      const err = this.nextRefundFailure;
      this.nextRefundFailure = null;
      return Promise.reject(
        new StripeGatewayError({
          code: err.code,
          message: err.message,
          retryable: err.retryable,
        }),
      );
    }

    const existing = this.refundsByIdemKey.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }

    const nextSeq = ++this.seq;
    const refundId = `re_test_qc_${nextSeq}`;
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

  public markSessionPaid(
    sessionId: string,
    overrides: Partial<VerifiedStripeCheckoutSession> = {},
  ): VerifiedStripeCheckoutSession {
    const current = this.sessions.get(sessionId);
    if (!current) {
      throw new Error(`Missing test session ${sessionId}`);
    }
    const chargeId = overrides.chargeId ?? `ch_test_${sessionId}`;
    const updated: VerifiedStripeCheckoutSession = {
      ...current,
      status: 'complete',
      paymentStatus: 'paid',
      paymentIntentStatus: 'succeeded',
      chargeId,
      ...overrides,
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

  public buildSignedPaymentIntentEvent(params: { eventId: string; paymentIntentId: string }): {
    rawBody: string;
    signatureHeader: string;
  } {
    const pi = this.paymentIntents.get(params.paymentIntentId);
    if (!pi) {
      throw new Error(`Missing paymentIntent ${params.paymentIntentId}`);
    }
    const rawBody = JSON.stringify({
      id: params.eventId,
      object: 'event',
      api_version: '2026-11-18.endive',
      created: Math.floor(Date.now() / 1000),
      livemode: false,
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: pi.id,
          object: 'payment_intent',
          latest_charge: pi.latestChargeId,
          amount: pi.amount,
          amount_received: pi.amountReceived,
          currency: pi.currency.toLowerCase(),
          status: pi.status,
          metadata: pi.metadata,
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
  'Stage 08 Stripe Payments, Webhooks, Settlement & Refunds (Live Replica Set)',
  () => {
    let adminUserId = '';
    let customerAId = '';
    let customerBId = '';
    let product155Id = '';
    let gateway: InMemoryStripeGateway;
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
      gateway = new InMemoryStripeGateway();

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
        RefundModel.deleteMany({}).exec(),
        WebhookEventModel.deleteMany({}).exec(),
      ]);

      await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
      const adminBoot = await bootstrapInitialAdmin({
        name: 'Payments Admin',
        email: 'payments-admin@quickcart.test',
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
          enabledPaymentMethods: ['cod', 'stripe'],
          reservationMinutes: 15,
          expectedVersion: currentSettings?.version ?? 0,
        },
        {
          config: {
            stripeSecretKey: ['sk', 'test', 'stage08admin0123456'].join('_'),
            stripeWebhookSecret: TEST_WEBHOOK_SECRET,
          },
          correlationId: resolveCorrelationId(undefined),
          now: new Date('2026-12-08T08:00:00.000Z'),
        },
      );

      const transport = createMockCloudinaryTransport();
      const cat = await createAdminCategory(
        adminUserId,
        { name: 'Fresh Staples', sortOrder: 1 },
        {
          correlationId: resolveCorrelationId(undefined),
          now: new Date('2026-12-08T08:00:00.000Z'),
        },
      );

      const upload = await uploadValidatedMedia(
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

      // ₹155 item + ₹35 delivery fee = ₹190 (19000 paise) exact sandbox fixture
      const prod = await createAdminProduct(
        adminUserId,
        {
          sku: 'QC-BASKET-155',
          name: 'Artisan Basmati Rice',
          categoryId: cat.id,
          unit: '1 kg',
          priceMinor: 15500,
          initialOnHand: 6,
          lowStockThreshold: 2,
          imageUploadRef: upload.uploadRef,
        },
        {
          correlationId: resolveCorrelationId(undefined),
          uploadRefHmacKey: TEST_HMAC_KEY,
          idempotencyKey: 's08-seed-rice-0001',
        },
      );
      product155Id = prod.product.id;

      customerAId = await createVerifiedCustomer({
        name: 'Customer Alpha',
        email: 'alpha.s08@quickcart.test',
        phone: '+919800000001',
      });
      customerBId = await createVerifiedCustomer({
        name: 'Customer Beta',
        email: 'beta.s08@quickcart.test',
        phone: '+919800000002',
      });
    });

    afterAll(async () => {
      await disconnectFromDatabase().catch(() => undefined);
    });

    it('settles a ₹190 (19000 paise) Stripe order only upon backend webhook verification and ignores duplicate event delivery without double commit', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: product155Id, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'stripe',
        },
        {
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          quoteTtlSeconds: 300,
          stripeProviderReady: true,
          now,
        },
      );
      expect(quote.pricing.totalMinor).toBe(19000);

      const placed = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 's08-stripe-ord-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });

      expect(placed.replayed).toBe(false);
      expect(placed.result.order.orderStatus).toBe('Pending');
      expect(placed.result.order.paymentMethod).toBe('stripe');
      expect(placed.result.order.paymentStatus).toBe('Pending');
      expect(placed.result.payment.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com/);

      // Identical replay returns exact same order & payment attempt without creating a second session
      const replayed = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 's08-stripe-ord-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });
      expect(replayed.replayed).toBe(true);
      expect(replayed.result.order.id).toBe(placed.result.order.id);
      expect(gateway.createSessionCallCount).toBe(1);

      // Before webhook confirmation (e.g. visiting /payment/return): still Pending & stock only reserved
      const preReturnState = await getOrderPaymentStatusService(
        customerAId,
        placed.result.order.id,
        {
          now,
        },
      );
      expect(preReturnState.orderStatus).toBe('Pending');
      expect(preReturnState.paymentStatus).toBe('Pending');
      expect(preReturnState.canRetry).toBe(true);
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.onHand).toBe(6);
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.reserved).toBe(1);

      // Invalid webhook signature -> 400 INVALID_SIGNATURE, zero inbox records
      await expect(
        ingestStripeWebhookService({
          rawBody: '{"id":"evt_tampered"}',
          signatureHeader: 't=1,v1=deadbeef',
          gateway,
          now,
        }),
      ).rejects.toMatchObject({ httpStatus: 400, code: 'INVALID_SIGNATURE' });
      expect(await WebhookEventModel.countDocuments({}).exec()).toBe(0);

      // Simulate hosted Checkout completion
      const attemptDoc = await PaymentAttemptModel.findById(placed.result.payment.paymentAttemptId)
        .lean()
        .exec();
      const sessionId = attemptDoc?.stripeSessionId;
      expect(sessionId).toBeTruthy();
      const paidSession = gateway.markSessionPaid(sessionId!);
      const signedEvt1 = gateway.buildSignedSessionEvent({
        eventId: 'evt_qc_session_done_1',
        eventType: 'checkout.session.completed',
        sessionId: sessionId!,
      });

      const ingest1 = await ingestStripeWebhookService({
        rawBody: signedEvt1.rawBody,
        signatureHeader: signedEvt1.signatureHeader,
        gateway,
        now,
      });
      expect(ingest1.ack).toEqual({ received: true });
      expect(ingest1.deduplicated).toBe(false);

      // Duplicate redelivery of same event ID -> deduplicated { received: true }
      const ingestDup = await ingestStripeWebhookService({
        rawBody: signedEvt1.rawBody,
        signatureHeader: signedEvt1.signatureHeader,
        gateway,
        now,
      });
      expect(ingestDup.ack).toEqual({ received: true });
      expect(ingestDup.deduplicated).toBe(true);
      expect(await WebhookEventModel.countDocuments({}).exec()).toBe(1);

      // Process verified inbox event
      const proc1 = await processNextWebhookEvent({
        gateway,
        correlationId: resolveCorrelationId(undefined),
        nowFn: () => now,
      });
      expect(proc1.processed).toBe(true);
      expect(proc1.outcome).toBe('Completed');

      const postReceipt = await getCustomerOrderDetailService(customerAId, placed.result.order.id);
      expect(postReceipt.orderStatus).toBe('Confirmed');
      expect(postReceipt.payment.paymentStatus).toBe('Paid');
      expect(postReceipt.reservation.status).toBe('Committed');
      expect(postReceipt.timeline.map((t) => t.toStatus)).toEqual(['Pending', 'Confirmed']);

      const itemAfterCommit = await GroceryItemModel.findById(product155Id).lean().exec();
      expect(itemAfterCommit?.onHand).toBe(5);
      expect(itemAfterCommit?.reserved).toBe(0);

      // Distinct second event referring to the SAME settled charge/PaymentIntent -> zero extra commit/refund
      const signedEvt2 = gateway.buildSignedPaymentIntentEvent({
        eventId: 'evt_qc_pi_succeeded_2',
        paymentIntentId: paidSession.paymentIntentId!,
      });
      await ingestStripeWebhookService({
        rawBody: signedEvt2.rawBody,
        signatureHeader: signedEvt2.signatureHeader,
        gateway,
        now,
      });
      await processNextWebhookEvent({
        gateway,
        correlationId: resolveCorrelationId(undefined),
        nowFn: () => now,
      });

      expect(
        await InventoryMovementModel.countDocuments({
          orderId: new Types.ObjectId(placed.result.order.id),
          type: 'Commit',
        }).exec(),
      ).toBe(1);
      expect(await RefundModel.countDocuments({}).exec()).toBe(0);
    });

    it('recovers lost Checkout Session response via providerIdempotencyKey and quarantines mismatched amounts without confirming stock', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      gateway.dropNextCreateSessionResponse = true;

      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: product155Id, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'stripe',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, stripeProviderReady: true, now },
      );

      // API-034 commits Pending order even when Stripe session create response timed out
      const placed = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 's08-lost-resp-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });
      expect(placed.result.order.orderStatus).toBe('Pending');
      expect(placed.result.payment.checkoutUrl).toBeNull();
      expect(
        await PaymentAttemptModel.countDocuments({
          orderId: new Types.ObjectId(placed.result.order.id),
        }).exec(),
      ).toBe(1);

      // Worker runs PaymentSessionCreate using exact same providerIdempotencyKey -> recovers the single session!
      const recovered = await createStripeCheckoutSessionForAttempt({
        paymentAttemptId: placed.result.payment.paymentAttemptId,
        appOrigin: 'http://localhost:3000',
        gateway,
        now,
      });
      expect(recovered.stripeSessionId).toBeTruthy();
      expect(recovered.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com/);
      expect(gateway.sessions.size).toBe(1);

      // Now tamper provider amountTotal -> 9999 paise instead of 19000 -> quarantined
      gateway.markSessionPaid(recovered.stripeSessionId!, { amountTotal: 9999 });
      const badEvt = gateway.buildSignedSessionEvent({
        eventId: 'evt_qc_mismatch_amt',
        eventType: 'checkout.session.completed',
        sessionId: recovered.stripeSessionId!,
      });
      await ingestStripeWebhookService({
        rawBody: badEvt.rawBody,
        signatureHeader: badEvt.signatureHeader,
        gateway,
        now,
      });
      await processNextWebhookEvent({
        gateway,
        correlationId: resolveCorrelationId(undefined),
        nowFn: () => now,
      });

      const orderDoc = await OrderModel.findById(placed.result.order.id).lean().exec();
      const attemptDoc = await PaymentAttemptModel.findById(placed.result.payment.paymentAttemptId)
        .lean()
        .exec();
      expect(orderDoc?.orderStatus).toBe('Pending');
      expect(orderDoc?.paymentStatus).toBe('Failed');
      expect(attemptDoc?.status).toBe('Failed');
      expect(attemptDoc?.failureCode).toBe('AMOUNT_MISMATCH');
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.onHand).toBe(6);
    });

    it('enforces customer ownership (404), non-admin access denial (403), checkoutUrl redaction for admins, idempotent retry (API-039), and manual reconcile (API-073)', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: product155Id, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'stripe',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, stripeProviderReady: true, now },
      );
      const placed = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 's08-retry-base-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });

      // Cross-customer access denied 404
      await expect(
        getOrderPaymentStatusService(customerBId, placed.result.order.id),
      ).rejects.toMatchObject({ httpStatus: 404, code: 'NOT_FOUND' });

      await expect(
        retryOrderPaymentService(
          customerBId,
          placed.result.order.id,
          { expectedVersion: 0 },
          {
            correlationId: resolveCorrelationId(undefined),
            idempotencyKey: 'cross-cust-retry-01',
            appOrigin: 'http://localhost:3000',
            gateway,
            now,
          },
        ),
      ).rejects.toMatchObject({ httpStatus: 404, code: 'NOT_FOUND' });

      // Non-admin finance read denied 403
      await expect(listAdminPaymentsService(customerAId, {})).rejects.toMatchObject({
        httpStatus: 403,
        code: 'FORBIDDEN',
      });

      // Customer A retries payment (API-039) -> attempt #2 created, attempt #1 superseded
      const retry1 = await retryOrderPaymentService(
        customerAId,
        placed.result.order.id,
        { expectedVersion: 0 },
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'cust-retry-attempt-02',
          appOrigin: 'http://localhost:3000',
          gateway,
          now,
        },
      );
      expect(retry1.replayed).toBe(false);
      expect(retry1.result.payment.attemptNumber).toBe(2);
      expect(retry1.result.checkoutUrl).toMatch(/^https:\/\/checkout\.stripe\.com/);

      // Identical retry replays without creating attempt #3
      const retryDup = await retryOrderPaymentService(
        customerAId,
        placed.result.order.id,
        { expectedVersion: 0 },
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'cust-retry-attempt-02',
          appOrigin: 'http://localhost:3000',
          gateway,
          now,
        },
      );
      expect(retryDup.replayed).toBe(true);
      expect(retryDup.result.payment.id).toBe(retry1.result.payment.id);

      // Admin payments ledger NEVER exposes checkoutUrl
      const adminList = await listAdminPaymentsService(adminUserId, {});
      expect(adminList.items.length).toBe(2);
      for (const item of adminList.items) {
        expect(item.checkoutUrl).toBeNull();
      }

      // Attempt #2 succeeds at Stripe (webhook dropped) -> Admin invokes reconcile (API-073)
      gateway.markSessionPaid(retry1.result.payment.providerSessionId!);
      const reconcileRes = await reconcileAdminPaymentService(
        adminUserId,
        retry1.result.payment.id,
        { reason: 'Investigating dropped webhook for customer attempt #2', expectedVersion: 1 },
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'admin-reconcile-key-01',
          now,
        },
      );
      expect(reconcileRes.result.payment.checkoutUrl).toBeNull();

      const reconcileJob = await OperationJobModel.findById(reconcileRes.result.jobId)
        .lean()
        .exec();
      expect(reconcileJob?.jobType).toBe('PaymentReconcile');

      const reconcileOutcome = await runPaymentReconcileJob({
        paymentAttemptId: retry1.result.payment.id,
        ...(retry1.result.payment.providerSessionId
          ? { stripeSessionId: retry1.result.payment.providerSessionId }
          : {}),
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now,
      });
      expect(reconcileOutcome.outcome).toBe('Confirmed');

      const confirmedState = await getOrderPaymentStatusService(
        customerAId,
        placed.result.order.id,
      );
      expect(confirmedState.orderStatus).toBe('Confirmed');
      expect(confirmedState.paymentStatus).toBe('Paid');
      expect(confirmedState.primaryAttemptId).toBe(retry1.result.payment.id);
      expect(confirmedState.canRetry).toBe(false);
    });

    it('creates exactly one full refund on genuine excess payment and late payment without reviving Cancelled orders, and supports audited refund retry', async () => {
      const now = new Date('2026-12-08T09:00:00.000Z');
      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId: product155Id, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000001',
          paymentMethod: 'stripe',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, stripeProviderReady: true, now },
      );

      const placed = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId(undefined),
        idempotencyKey: 's08-excess-ord-0001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });
      const attempt1Id = placed.result.payment.paymentAttemptId;
      const attempt1SessionId = (await PaymentAttemptModel.findById(attempt1Id).lean().exec())!
        .stripeSessionId!;

      // Customer retries -> attempt2 created; BOTH attempt1 and attempt2 get paid at Stripe
      const retry = await retryOrderPaymentService(
        customerAId,
        placed.result.order.id,
        { expectedVersion: 0 },
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 's08-excess-retry-001',
          appOrigin: 'http://localhost:3000',
          gateway,
          now,
        },
      );
      const attempt2Id = retry.result.payment.id;
      const attempt2SessionId = retry.result.payment.providerSessionId!;

      gateway.markSessionPaid(attempt2SessionId);
      gateway.markSessionPaid(attempt1SessionId);

      // Settle attempt2 first -> primary winner!
      const settle2 = await runPaymentReconcileJob({
        paymentAttemptId: attempt2Id,
        stripeSessionId: attempt2SessionId,
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now,
      });
      expect(settle2.outcome).toBe('Confirmed');

      // Settle attempt1 second -> recorded Paid non-primary + auto-queues ONE ExcessPayment refund
      const settle1 = await runPaymentReconcileJob({
        paymentAttemptId: attempt1Id,
        stripeSessionId: attempt1SessionId,
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now,
      });
      expect(settle1.outcome).toBe('RefundQueued');
      expect(settle1.refundId).toBeTruthy();

      const refundBeforeFail = await RefundModel.findById(settle1.refundId!).lean().exec();
      expect(refundBeforeFail?.reasonType).toBe('ExcessPayment');
      expect(refundBeforeFail?.amountMinor).toBe(19000);
      expect(refundBeforeFail?.providerOperationVersion).toBe(1);

      // Simulate terminal failure on v1 refund -> RefundFailed -> admin retries via API-072 -> succeeds on v2
      gateway.nextRefundFailure = {
        code: 'PROVIDER_REJECTED',
        retryable: false,
        message: 'Simulated terminal gateway decline on attempt v1',
      };
      await runRefundSubmitJob({
        refundId: settle1.refundId!,
        providerOperationVersion: 1,
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now,
      });

      const failedRefund = await RefundModel.findById(settle1.refundId!).lean().exec();
      expect(failedRefund?.status).toBe('RefundFailed');

      const adminRetryRes = await retryAdminRefundService(
        adminUserId,
        settle1.refundId!,
        {
          reason: 'Retrying after gateway decline resolution',
          expectedVersion: failedRefund!.version,
        },
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 'admin-refund-retry-01',
          now,
        },
      );
      expect(adminRetryRes.result.refund.providerOperationVersion).toBe(2);
      expect(adminRetryRes.result.refund.priorProviderOperations).toHaveLength(1);

      await runRefundSubmitJob({
        refundId: settle1.refundId!,
        providerOperationVersion: 2,
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now,
      });

      const completedRefund = await RefundModel.findById(settle1.refundId!).lean().exec();
      expect(completedRefund?.status).toBe('Refunded');

      // Primary winning payment on order MUST survive refunding the excess attempt
      const orderAfterExcess = await OrderModel.findById(placed.result.order.id).lean().exec();
      expect(orderAfterExcess?.orderStatus).toBe('Confirmed');
      expect(orderAfterExcess?.paymentStatus).toBe('Paid');
      expect(orderAfterExcess?.primaryPaymentAttemptId?.toHexString()).toBe(attempt2Id);
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.onHand).toBe(5);

      const adminRefundList = await listAdminRefundsService(adminUserId, {
        reasonType: 'ExcessPayment',
      });
      expect(adminRefundList.items).toHaveLength(1);

      // Second scenario: Reservation expires, THEN late payment settles -> Cancelled order never revived,
      // LatePayment full refund created once, stock remains un-decremented!
      const quoteLate = await quoteCheckout(
        customerBId,
        {
          items: [{ productId: product155Id, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.5955, 12.9722] },
          contactPhone: '+919800000002',
          paymentMethod: 'stripe',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY, stripeProviderReady: true, now },
      );

      const placedLate = await createCheckoutOrder(
        customerBId,
        toOrderSubmitInputFromQuote(quoteLate),
        {
          correlationId: resolveCorrelationId(undefined),
          idempotencyKey: 's08-late-ord-0001',
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          stripeProviderReady: true,
          appOrigin: 'http://localhost:3000',
          stripeGateway: gateway,
          now,
        },
      );
      const lateAttemptId = placedLate.result.payment.paymentAttemptId;
      const lateSessionId = (await PaymentAttemptModel.findById(lateAttemptId).lean().exec())!
        .stripeSessionId!;

      const afterDeadline = new Date(now.getTime() + 16 * 60_000);
      await expireDueReservations({ now: afterDeadline, limit: 20 });

      // Expired reservation denies retry
      await expect(
        retryOrderPaymentService(
          customerBId,
          placedLate.result.order.id,
          { expectedVersion: 1 },
          {
            correlationId: resolveCorrelationId(undefined),
            idempotencyKey: 's08-late-retry-denied',
            appOrigin: 'http://localhost:3000',
            gateway,
            now: afterDeadline,
          },
        ),
      ).rejects.toMatchObject({ httpStatus: 409, code: 'RESERVATION_EXPIRED' });

      // Late webhook arrives -> queues LatePayment refund without reviving Cancelled order
      gateway.markSessionPaid(lateSessionId);
      const lateEvt = gateway.buildSignedSessionEvent({
        eventId: 'evt_qc_late_pay',
        eventType: 'checkout.session.completed',
        sessionId: lateSessionId,
      });
      await ingestStripeWebhookService({
        rawBody: lateEvt.rawBody,
        signatureHeader: lateEvt.signatureHeader,
        gateway,
        now: afterDeadline,
      });
      await processNextWebhookEvent({
        gateway,
        correlationId: resolveCorrelationId(undefined),
        nowFn: () => afterDeadline,
      });

      const cancelledOrder = await OrderModel.findById(placedLate.result.order.id).lean().exec();
      expect(cancelledOrder?.orderStatus).toBe('Cancelled');
      expect(cancelledOrder?.paymentStatus).toBe('RefundPending');
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.onHand).toBe(5);
      expect((await GroceryItemModel.findById(product155Id).lean().exec())?.reserved).toBe(0);

      const lateRefund = await RefundModel.findOne({ orderId: cancelledOrder!._id }).lean().exec();
      expect(lateRefund?.reasonType).toBe('LatePayment');
      await runRefundSubmitJob({
        refundId: lateRefund!._id.toHexString(),
        providerOperationVersion: 1,
        gateway,
        correlationId: resolveCorrelationId(undefined),
        now: afterDeadline,
      });
      expect(
        (await OrderModel.findById(placedLate.result.order.id).lean().exec())?.paymentStatus,
      ).toBe('Refunded');
    });
  },
);
