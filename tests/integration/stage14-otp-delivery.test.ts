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
  activateStaffByInvite,
  bootstrapInitialAdmin,
  claimCourierAssignmentService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  dispatchAdminOrderService,
  getAdminOrderDetailService,
  getCourierActiveOrderService,
  getCustomerOrderOtpService,
  getOrderTrackingService,
  inviteStaff,
  pickupCourierAssignmentService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  regenerateCustomerOrderOtpService,
  registerCustomer,
  sendPhoneVerificationCode,
  startCourierTripService,
  updateAdminStoreSettings,
  updateCourierAvailabilityService,
  updateOwnProfile,
  uploadValidatedMedia,
  verifyAndSettleStripeAttempt,
  verifyDeliveryOtpAndCompleteService,
  verifyEmailByToken,
  verifyPhoneCode,
  type DispatchCommandContext,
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
  DeliveryAssignmentModel,
  DeliveryOtpModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryMovementModel,
  InventoryReservationModel,
  NotificationModel,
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

const TEST_HMAC_KEY = 'stage14-test-hmac-key-material-32chars';
const TEST_ENC_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_ENC_KEY_V2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEST_OTP_HMAC_V1 = 'stage14-otp-hmac-key-v1-32chars-ok';
const TEST_OTP_HMAC_V2 = 'stage14-otp-hmac-key-v2-32chars-ok';
const TEST_WEBHOOK_SECRET = ['whsec', 'stage14', 'test', 'secret', '0123456789'].join('_');

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: TEST_HMAC_KEY,
  accountMessageEncryptionKey: TEST_ENC_KEY_V1,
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
  line1: '14 Church Street',
  line2: 'Floor 4',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560001',
  deliveryInstructions: 'Call at lobby gate',
};

class InMemoryStripeGateway implements StripePaymentTransport {
  public sessions = new Map<string, VerifiedStripeCheckoutSession>();
  public sessionsByIdemKey = new Map<string, VerifiedStripeCheckoutSession>();
  public paymentIntents = new Map<string, VerifiedStripePaymentIntent>();
  public refunds = new Map<string, VerifiedStripeRefund>();
  public refundsByIdemKey = new Map<string, VerifiedStripeRefund>();
  private seq = 300;
  private readonly verifierStripe = new Stripe(
    ['sk', 'test', 'stage14verifier0123456789'].join('_'),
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
    const sessionId = `cs_test_qc14_${nextSeq}`;
    const piId = `pi_test_qc14_${nextSeq}`;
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

  public createRefund(input: CreateStripeRefundInput): Promise<VerifiedStripeRefund> {
    const existing = this.refundsByIdemKey.get(input.idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }

    const nextSeq = ++this.seq;
    const refundId = `re_test_qc14_${nextSeq}`;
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

  public verifyWebhookEvent(rawBody: Uint8Array | string, signatureHeader: string) {
    const rawBuffer =
      typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
    const payloadDigest = crypto.createHash('sha256').update(rawBuffer).digest('hex');
    const event = this.verifierStripe.webhooks.constructEvent(
      rawBuffer,
      signatureHeader,
      TEST_WEBHOOK_SECRET,
    );
    return extractAllowlistedWebhookSummary(event, payloadDigest);
  }
}

function makeMediaTransport(): CloudinaryMediaTransport {
  let seq = 1;
  return {
    uploadImage: (input) => {
      const n = seq++;
      const publicId = `${input.folder}/s14-item-${n}`;
      return Promise.resolve({
        publicId,
        secureUrl: `https://res.cloudinary.com/${input.cloudName}/image/upload/v1/${publicId}.png`,
        optimizedUrl: `https://res.cloudinary.com/${input.cloudName}/image/upload/f_auto,q_auto/v1/${publicId}.png`,
        bytes: input.bytes.byteLength,
        width: 800,
        height: 800,
        format: 'png',
        mimeType: 'image/png',
      });
    },
    destroyImage: (input) =>
      Promise.resolve({
        publicId: input.publicId,
        outcome: 'deleted',
      }),
  };
}

function makeIdentityContext(): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(undefined),
    clientIp: '127.0.0.1',
    dispatchNow: true,
  };
}

function extractTokenFromLastEmail(): string {
  const messages = getCapturedAccountMessages();
  const lastEmail = [...messages].reverse().find((msg) => msg.channel === 'email');
  const match = lastEmail?.body.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    throw new Error('Expected verification/invite token in captured email');
  }
  return match[1];
}

function extractOtpFromLastSms(): string {
  const messages = getCapturedAccountMessages();
  const lastSms = [...messages].reverse().find((msg) => msg.channel === 'sms');
  const match = lastSms?.body.match(/\b(\d{6})\b/);
  if (!match?.[1]) {
    throw new Error('Expected 6-digit OTP in captured SMS');
  }
  return match[1];
}

function makeDispatchOtpCtx(
  overrides: Partial<DispatchCommandContext> & { correlationId: string },
): DispatchCommandContext {
  return {
    correlationId: overrides.correlationId,
    idempotencyKey: overrides.idempotencyKey,
    now: overrides.now,
    otpEncryptionKey: overrides.otpEncryptionKey ?? TEST_ENC_KEY_V1,
    otpEncryptionKeyId: overrides.otpEncryptionKeyId ?? 'enc-v1',
    otpPreviousEncryptionKey: overrides.otpPreviousEncryptionKey,
    otpPreviousEncryptionKeyId: overrides.otpPreviousEncryptionKeyId,
    otpHmacKey: overrides.otpHmacKey ?? TEST_OTP_HMAC_V1,
    otpHmacKeyId: overrides.otpHmacKeyId ?? 'hmac-v1',
    otpPreviousHmacKey: overrides.otpPreviousHmacKey,
    otpPreviousHmacKeyId: overrides.otpPreviousHmacKeyId,
    otpTtlMinutes: overrides.otpTtlMinutes ?? 30,
    otpMaxAttempts: overrides.otpMaxAttempts ?? 5,
    otpResendCooldownSeconds: overrides.otpResendCooldownSeconds ?? 60,
    otpMaxTotalFailedAttempts: overrides.otpMaxTotalFailedAttempts ?? 15,
    otpMaxRegenerations: overrides.otpMaxRegenerations ?? 3,
  };
}

function wrongSixDigitCode(actual: string): string {
  return actual === '000000' ? '111111' : '000000';
}

async function seedStage14ActorsAndProduct() {
  clearCapturedAccountMessages();
  const ctx = makeIdentityContext();

  const adminBootstrap = await bootstrapInitialAdmin({
    email: 'admin.stage14@quickcart.test',
    password: 'AdminPassword14!',
    name: 'Stage 14 Admin',
    phone: '+919900112214',
    config: TEST_IDENTITY_CONFIG,
    correlationId: ctx.correlationId,
  });
  await UserModel.updateOne(
    { _id: new Types.ObjectId(adminBootstrap.userId) },
    { $set: { emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() } },
  );
  const adminId = adminBootstrap.userId;

  await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  const initialStore = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean();
  await updateAdminStoreSettings(
    adminId,
    {
      name: 'QuickCart Bengaluru Central',
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      deliveryRadiusMeters: 12000,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      isOrderingEnabled: true,
      enabledPaymentMethods: ['cod', 'stripe'],
      minimumSubtotalMinor: 5000,
      deliveryFeeMinor: 2500,
      freeDeliveryThresholdMinor: 50000,
      courierPayoutMinor: 5500,
      offerMinutes: 10,
      staleLocationSeconds: 30,
      businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        day,
        startMinute: 0,
        endMinute: 1440,
      })),
      expectedVersion: initialStore?.version ?? 0,
    },
    {
      config: {
        stripeSecretKey: ['sk', 'test', 'dummy_stage14_key'].join('_'),
        stripeWebhookSecret: TEST_WEBHOOK_SECRET,
      },
      correlationId: ctx.correlationId,
    },
  );

  // Customer A
  await registerCustomer(
    {
      email: 'cust-a.stage14@quickcart.test',
      password: 'CustomerPassword14!',
      name: 'Customer Alpha',
    },
    ctx,
  );
  await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
  const custADoc = await UserModel.findOne({
    normalizedEmail: 'cust-a.stage14@quickcart.test',
  }).lean();
  const customerAId = custADoc!._id.toHexString();
  await updateOwnProfile(
    customerAId,
    { name: 'Customer Alpha', phone: '+919876543214', expectedVersion: custADoc!.version },
    ctx,
  );
  await sendPhoneVerificationCode(customerAId, ctx);
  await verifyPhoneCode(customerAId, { code: extractOtpFromLastSms() }, ctx);

  // Customer B
  await registerCustomer(
    {
      email: 'cust-b.stage14@quickcart.test',
      password: 'CustomerPassword14!',
      name: 'Customer Beta',
    },
    ctx,
  );
  await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
  const custBDoc = await UserModel.findOne({
    normalizedEmail: 'cust-b.stage14@quickcart.test',
  }).lean();
  const customerBId = custBDoc!._id.toHexString();
  await updateOwnProfile(
    customerBId,
    { name: 'Customer Beta', phone: '+919876543215', expectedVersion: custBDoc!.version },
    ctx,
  );
  await sendPhoneVerificationCode(customerBId, ctx);
  await verifyPhoneCode(customerBId, { code: extractOtpFromLastSms() }, ctx);

  // Delivery Courier
  await inviteStaff(
    adminId,
    { email: 'courier.stage14@quickcart.test', name: 'Courier Dash', role: 'delivery' },
    'invite-courier-stage14-0001',
    ctx,
  );
  await activateStaffByInvite(
    {
      token: extractTokenFromLastEmail(),
      name: 'Courier Dash',
      phone: '+919811112214',
      password: 'CourierPassword14!',
    },
    ctx,
  );
  const courierDoc = await UserModel.findOne({
    normalizedEmail: 'courier.stage14@quickcart.test',
  }).lean();
  const courierId = courierDoc!._id.toHexString();
  await sendPhoneVerificationCode(courierId, ctx);
  await verifyPhoneCode(courierId, { code: extractOtpFromLastSms() }, ctx);
  await UserModel.updateOne({ _id: courierDoc!._id }, { $set: { lastSeenAt: new Date() } });
  await updateCourierAvailabilityService(
    courierId,
    { isAvailable: true, expectedVersion: courierDoc!.version },
    { now: new Date() },
  );

  const cat = await createAdminCategory(
    adminId,
    { name: 'Dairy & Fresh', sortOrder: 1 },
    { correlationId: ctx.correlationId },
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
      transport: makeMediaTransport(),
      correlationId: ctx.correlationId,
    },
  );
  const createdProduct = await createAdminProduct(
    adminId,
    {
      name: 'Organic Milk 1L',
      sku: 'MILK-1L-S14',
      categoryId: cat.id,
      unit: '1 L',
      priceMinor: 12000,
      initialOnHand: 5,
      lowStockThreshold: 1,
      isActive: true,
      imageUploadRef: media.uploadRef,
    },
    {
      correlationId: ctx.correlationId,
      uploadRefHmacKey: TEST_HMAC_KEY,
      idempotencyKey: 'stage14-seed-milk-0001',
    },
  );

  return {
    adminId,
    customerAId,
    customerBId,
    courierId,
    productId: createdProduct.product.id,
  };
}

describeLiveReplicaSet(
  'Stage 14 Secure OTP & Delivery Completion (MongoDB Replica Set Integration)',
  () => {
    let stripeGateway: InMemoryStripeGateway;

    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI);
      await runAllMigrations();
    }, 60_000);

    afterAll(async () => {
      await disconnectFromDatabase();
    });

    beforeEach(async () => {
      clearCapturedAccountMessages();
      stripeGateway = new InMemoryStripeGateway();

      await Promise.all([
        AuditLogModel.deleteMany({}),
        CategoryModel.deleteMany({}),
        DeliveryAssignmentModel.deleteMany({}),
        DeliveryOtpModel.deleteMany({}),
        EventOutboxModel.deleteMany({}),
        GroceryItemModel.deleteMany({}),
        InventoryMovementModel.deleteMany({}),
        InventoryReservationModel.deleteMany({}),
        NotificationModel.deleteMany({}),
        OrderModel.deleteMany({}),
        OrderStatusHistoryModel.deleteMany({}),
        PaymentAttemptModel.deleteMany({}),
        RefundModel.deleteMany({}),
        StoreSettingsModel.deleteMany({}),
        UserModel.deleteMany({}),
        UserSessionModel.deleteMany({}),
        WebhookEventModel.deleteMany({}),
      ]);
    });

    it('completes COD order via OTP with exact cash confirmation, settles payment, locks payout snapshot, scrubs OTP secrets, and replays idempotently', async () => {
      const { adminId, customerAId, customerBId, courierId, productId } =
        await seedStage14ActorsAndProduct();
      const cid = resolveCorrelationId('stage14-cod');
      const now = new Date();

      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId, quantity: 2 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
          contactPhone: '+919876543214',
          paymentMethod: 'cod',
        },
        {
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          quoteTtlSeconds: 300,
          stripeProviderReady: true,
          now,
        },
      );

      const created = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: cid,
        idempotencyKey: 'stage14-cod-order-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway,
        now,
      });
      const orderId = created.result.order.id;

      const prep = await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: created.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage14-cod-prep-001' },
      );
      const ready = await readyAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: prep.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage14-cod-ready-001' },
      );
      const dispatched = await dispatchAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: ready.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage14-cod-disp-001' },
      );
      const assignmentId = dispatched.result.assignment!.id;
      expect(dispatched.result.assignment!.courierPayoutMinor).toBe(5500);

      // Admin raises default courier payout AFTER dispatch; assignment must preserve dispatch snapshot (5500)
      const latestStore = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean();
      await updateAdminStoreSettings(
        adminId,
        { courierPayoutMinor: 8900, expectedVersion: latestStore!.version },
        {
          config: {
            stripeSecretKey: ['sk', 'test', 'dummy_stage14_key'].join('_'),
            stripeWebhookSecret: TEST_WEBHOOK_SECRET,
          },
          correlationId: cid,
        },
      );

      const claimed = await claimCourierAssignmentService(
        courierId,
        assignmentId,
        { expectedVersion: 0 },
        { correlationId: cid, idempotencyKey: 'stage14-cod-claim-001' },
      );
      const pickedUp = await pickupCourierAssignmentService(
        courierId,
        assignmentId,
        { expectedVersion: claimed.result.assignment.version },
        { correlationId: cid, idempotencyKey: 'stage14-cod-pickup-001' },
      );

      const tStart = new Date('2026-12-12T10:00:00.000Z');
      const started = await startCourierTripService(
        courierId,
        assignmentId,
        { expectedVersion: pickedUp.result.assignment!.version },
        makeDispatchOtpCtx({
          correlationId: cid,
          idempotencyKey: 'stage14-cod-start-001',
          now: tStart,
        }),
      );

      // Access control: customer B, courier, and admin are denied on API-061 and API-062
      await expect(
        getCustomerOrderOtpService(
          customerBId,
          orderId,
          makeDispatchOtpCtx({ correlationId: cid, now: tStart }),
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', httpStatus: 404 });

      await expect(
        getCustomerOrderOtpService(
          courierId,
          orderId,
          makeDispatchOtpCtx({ correlationId: cid, now: tStart }),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', httpStatus: 403 });

      await expect(
        getCustomerOrderOtpService(
          adminId,
          orderId,
          makeDispatchOtpCtx({ correlationId: cid, now: tStart }),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', httpStatus: 403 });

      await expect(
        regenerateCustomerOrderOtpService(
          courierId,
          orderId,
          {},
          makeDispatchOtpCtx({
            correlationId: cid,
            idempotencyKey: 'stage14-regen-deny-courier',
            now: tStart,
          }),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', httpStatus: 403 });

      // Customer A fetches plaintext OTP via API-061
      const customerOtp = await getCustomerOrderOtpService(
        customerAId,
        orderId,
        makeDispatchOtpCtx({ correlationId: cid, now: new Date(tStart.getTime() + 10_000) }),
      );
      expect(customerOtp.result.code).toMatch(/^\d{6}$/);
      expect(customerOtp.result.codeVersion).toBe(1);
      expect(customerOtp.result.canRegenerate).toBe(false);
      expect(customerOtp.result.retryAfterSeconds).toBe(50);

      // Incorrect OTP persists failedAttempts outside rollback
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: wrongSixDigitCode(customerOtp.result.code),
            expectedVersion: started.result.assignment!.version,
            codCollected: true,
            collectedAmountMinor: created.result.order.pricing.totalMinor,
          },
          makeDispatchOtpCtx({
            correlationId: cid,
            idempotencyKey: 'stage14-verify-wrong-001',
            now: new Date(tStart.getTime() + 20_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_INVALID', httpStatus: 400 });

      const otpAfterWrong = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignmentId),
      }).lean();
      expect(otpAfterWrong?.failedAttempts).toBe(1);
      expect(otpAfterWrong?.totalFailedAttempts).toBe(1);

      // Replaying exact failed verification idempotency key does NOT double-count failedAttempts
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: wrongSixDigitCode(customerOtp.result.code),
            expectedVersion: started.result.assignment!.version,
            codCollected: true,
            collectedAmountMinor: created.result.order.pricing.totalMinor,
          },
          makeDispatchOtpCtx({
            correlationId: cid,
            idempotencyKey: 'stage14-verify-wrong-001',
            now: new Date(tStart.getTime() + 22_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_INVALID', httpStatus: 400 });

      const otpAfterReplayWrong = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignmentId),
      }).lean();
      expect(otpAfterReplayWrong?.failedAttempts).toBe(1);

      // Missing/mismatching COD confirmation returns 400 COD_CONFIRMATION_REQUIRED without consuming valid OTP or counting failedAttempts
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: customerOtp.result.code,
            expectedVersion: started.result.assignment!.version,
            codCollected: true,
            collectedAmountMinor: created.result.order.pricing.totalMinor - 100,
          },
          makeDispatchOtpCtx({
            correlationId: cid,
            idempotencyKey: 'stage14-verify-badcod-001',
            now: new Date(tStart.getTime() + 25_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'COD_CONFIRMATION_REQUIRED', httpStatus: 400 });

      const otpAfterBadCod = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignmentId),
      }).lean();
      expect(otpAfterBadCod?.consumedAt).toBeNull();
      expect(otpAfterBadCod?.failedAttempts).toBe(1);

      const movementsBeforeComplete = await InventoryMovementModel.countDocuments({
        orderId: new Types.ObjectId(orderId),
      });
      const stockBeforeComplete = (await GroceryItemModel.findById(productId).lean())!;

      // Complete COD delivery with valid OTP + exact cash confirmation
      const tDeliver = new Date(tStart.getTime() + 70_000);
      const completed = await verifyDeliveryOtpAndCompleteService(
        courierId,
        assignmentId,
        {
          code: customerOtp.result.code,
          expectedVersion: started.result.assignment!.version,
          codCollected: true,
          collectedAmountMinor: created.result.order.pricing.totalMinor,
        },
        makeDispatchOtpCtx({
          correlationId: cid,
          idempotencyKey: 'stage14-verify-ok-001',
          now: tDeliver,
        }),
      );
      expect(completed.replayed).toBe(false);
      expect(completed.result.order.orderStatus).toBe('Delivered');
      expect(completed.result.order.paymentStatus).toBe('Paid');
      expect(completed.result.assignment?.status).toBe('Completed');
      expect(completed.result.assignment?.custodyStatus).toBe('Resolved');
      expect(completed.result.assignment?.courierPayoutMinor).toBe(5500);

      // Stock untouched during delivery completion
      const stockAfterComplete = (await GroceryItemModel.findById(productId).lean())!;
      expect(stockAfterComplete.onHand).toBe(stockBeforeComplete.onHand);
      expect(stockAfterComplete.reserved).toBe(stockBeforeComplete.reserved);
      expect(
        await InventoryMovementModel.countDocuments({ orderId: new Types.ObjectId(orderId) }),
      ).toBe(movementsBeforeComplete);

      // COD PaymentAttempt settled to Paid
      const attempts = await PaymentAttemptModel.find({
        orderId: new Types.ObjectId(orderId),
      }).lean();
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.status).toBe('Paid');
      expect(attempts[0]?.paidAt).toBeInstanceOf(Date);

      // DeliveryOtp retained metadata while secret fields were $unset
      const consumedOtp = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignmentId),
      })
        .select('+ciphertext +nonce +authTag +verifier')
        .lean();
      expect(consumedOtp?.consumedAt).toBeInstanceOf(Date);
      expect(consumedOtp?.ciphertext).toBeUndefined();
      expect(consumedOtp?.nonce).toBeUndefined();
      expect(consumedOtp?.authTag).toBeUndefined();
      expect(consumedOtp?.verifier).toBeUndefined();

      // Courier active lock cleared cleanly
      const activeAfter = await getCourierActiveOrderService(courierId);
      expect(activeAfter.order).toBeNull();
      expect(activeAfter.custodyResolutionPending).toBe(false);

      // Tracking ended cleanly
      const trackAfter = await getOrderTrackingService(customerAId, 'customer', orderId);
      expect(trackAfter.connectionState).toBe('ended');
      expect(trackAfter.orderStatus).toBe('Delivered');

      // Notification & Outbox written cleanly
      const notif = await NotificationModel.findOne({
        userId: new Types.ObjectId(customerAId),
        type: 'order.delivered',
      }).lean();
      expect(notif).toBeTruthy();

      const outbox = await EventOutboxModel.findOne({
        aggregateId: new Types.ObjectId(orderId),
        eventType: 'orders.delivered',
      }).lean();
      expect(outbox).toBeTruthy();

      // Zero plaintext OTP leak scan across persisted records and command output
      const auditLogs = await AuditLogModel.find({}).lean();
      const leakTarget = JSON.stringify({
        completed,
        auditLogs,
        notif,
        outbox,
      });
      expect(leakTarget).not.toContain(customerOtp.result.code);

      // Lost-response replay on API-059 returns exact same result even after courier lock is cleared
      const replayedOk = await verifyDeliveryOtpAndCompleteService(
        courierId,
        assignmentId,
        {
          code: customerOtp.result.code,
          expectedVersion: started.result.assignment!.version,
          codCollected: true,
          collectedAmountMinor: created.result.order.pricing.totalMinor,
        },
        makeDispatchOtpCtx({
          correlationId: cid,
          idempotencyKey: 'stage14-verify-ok-001',
          now: new Date(tDeliver.getTime() + 5_000),
        }),
      );
      expect(replayedOk.replayed).toBe(true);
      expect(replayedOk.result.order.orderStatus).toBe('Delivered');

      // Reusing same Idempotency-Key with conflicting COD input returns 409 IDEMPOTENCY_CONFLICT
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: customerOtp.result.code,
            expectedVersion: started.result.assignment!.version,
            codCollected: false,
          },
          makeDispatchOtpCtx({
            correlationId: cid,
            idempotencyKey: 'stage14-verify-ok-001',
            now: new Date(tDeliver.getTime() + 6_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', httpStatus: 409 });

      // API-061 and API-062 denied after delivery completed
      await expect(
        getCustomerOrderOtpService(
          customerAId,
          orderId,
          makeDispatchOtpCtx({ correlationId: cid, now: tDeliver }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_NOT_AVAILABLE', httpStatus: 409 });
    });

    it('supports key rotation during Stripe trip, enforces 5-attempt lockout, cooldown, OTP_ROTATED, expiry & regeneration cap', async () => {
      const { adminId, customerAId, courierId, productId } = await seedStage14ActorsAndProduct();
      const cid = resolveCorrelationId('stage14-stripe');
      const now = new Date();

      const quote = await quoteCheckout(
        customerAId,
        {
          items: [{ productId, quantity: 1 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
          contactPhone: '+919876543214',
          paymentMethod: 'stripe',
        },
        {
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          quoteTtlSeconds: 300,
          stripeProviderReady: true,
          now,
        },
      );

      const created = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote), {
        correlationId: cid,
        idempotencyKey: 'stage14-stripe-order-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway,
        now,
      });
      const orderId = created.result.order.id;

      // Settle Stripe Checkout session
      const attemptDoc = await PaymentAttemptModel.findById(
        created.result.payment.paymentAttemptId,
      ).lean();
      expect(attemptDoc?.stripeSessionId).toBeTruthy();
      stripeGateway.markSessionPaid(attemptDoc!.stripeSessionId!);

      await verifyAndSettleStripeAttempt({
        paymentAttemptId: created.result.payment.paymentAttemptId,
        stripeSessionId: attemptDoc!.stripeSessionId!,
        gateway: stripeGateway,
        source: 'reconcile',
        correlationId: cid,
      });

      const confirmedOrder = (await getAdminOrderDetailService(adminId, orderId)).order;
      const prep = await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: confirmedOrder.version },
        { correlationId: cid, idempotencyKey: 'stage14-stripe-prep-001' },
      );
      const ready = await readyAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: prep.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage14-stripe-ready-001' },
      );
      const dispatched = await dispatchAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: ready.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage14-stripe-disp-001' },
      );
      const assignmentId = dispatched.result.assignment!.id;
      const claimed = await claimCourierAssignmentService(
        courierId,
        assignmentId,
        { expectedVersion: 0 },
        { correlationId: cid, idempotencyKey: 'stage14-stripe-claim-001' },
      );
      const pickedUp = await pickupCourierAssignmentService(
        courierId,
        assignmentId,
        { expectedVersion: claimed.result.assignment.version },
        { correlationId: cid, idempotencyKey: 'stage14-stripe-pickup-001' },
      );

      const t0 = new Date('2026-12-12T12:00:00.000Z');
      const started = await startCourierTripService(
        courierId,
        assignmentId,
        { expectedVersion: pickedUp.result.assignment!.version },
        makeDispatchOtpCtx({
          correlationId: cid,
          idempotencyKey: 'stage14-stripe-start-001',
          now: t0,
        }),
      );

      // Simulate key rotation from v1 -> v2 while v1 remains configured as previous fallback
      const rotatedCtx = (overrides: Partial<DispatchCommandContext> = {}) =>
        makeDispatchOtpCtx({
          correlationId: cid,
          otpEncryptionKey: TEST_ENC_KEY_V2,
          otpEncryptionKeyId: 'enc-v2',
          otpPreviousEncryptionKey: TEST_ENC_KEY_V1,
          otpPreviousEncryptionKeyId: 'enc-v1',
          otpHmacKey: TEST_OTP_HMAC_V2,
          otpHmacKeyId: 'hmac-v2',
          otpPreviousHmacKey: TEST_OTP_HMAC_V1,
          otpPreviousHmacKeyId: 'hmac-v1',
          ...overrides,
        });

      const otpV1 = await getCustomerOrderOtpService(
        customerAId,
        orderId,
        rotatedCtx({ now: new Date(t0.getTime() + 5_000) }),
      );
      expect(otpV1.result.codeVersion).toBe(1);

      // Exhaust 5 failed attempts on v1
      const wrongCode = wrongSixDigitCode(otpV1.result.code);
      for (let i = 1; i <= 4; i += 1) {
        await expect(
          verifyDeliveryOtpAndCompleteService(
            courierId,
            assignmentId,
            {
              code: wrongCode,
              expectedVersion: started.result.assignment!.version,
            },
            rotatedCtx({
              idempotencyKey: `stage14-stripe-wrong-${i}`,
              now: new Date(t0.getTime() + i * 2_000),
            }),
          ),
        ).rejects.toMatchObject({ code: 'OTP_INVALID', httpStatus: 400 });
      }

      // 5th attempt triggers OTP_ATTEMPTS_LIMITED on verify and GET
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: wrongCode,
            expectedVersion: started.result.assignment!.version,
          },
          rotatedCtx({
            idempotencyKey: 'stage14-stripe-wrong-5',
            now: new Date(t0.getTime() + 12_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_ATTEMPTS_LIMITED', httpStatus: 429 });

      await expect(
        getCustomerOrderOtpService(
          customerAId,
          orderId,
          rotatedCtx({ now: new Date(t0.getTime() + 14_000) }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_ATTEMPTS_LIMITED', httpStatus: 429 });

      // Regenerate during cooldown fails with 429 OTP_COOLDOWN
      await expect(
        regenerateCustomerOrderOtpService(
          customerAId,
          orderId,
          {},
          rotatedCtx({
            idempotencyKey: 'stage14-regen-cooldown-001',
            now: new Date(t0.getTime() + 20_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_COOLDOWN', httpStatus: 429 });

      // After cooldown, customer regenerates OTP -> v2 uses enc-v2/hmac-v2
      const tRegen1 = new Date(t0.getTime() + 65_000);
      const regen1 = await regenerateCustomerOrderOtpService(
        customerAId,
        orderId,
        { expectedCodeVersion: 1 },
        rotatedCtx({
          idempotencyKey: 'stage14-regen-ok-001',
          now: tRegen1,
        }),
      );
      expect(regen1.result.codeVersion).toBe(2);
      expect(regen1.result.retryAfterSeconds).toBe(60);

      // Previous code with explicit codeVersion 1 returns OTP_ROTATED
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: otpV1.result.code,
            codeVersion: 1,
            expectedVersion: started.result.assignment!.version,
          },
          rotatedCtx({
            idempotencyKey: 'stage14-verify-stale-version-001',
            now: new Date(tRegen1.getTime() + 5_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_ROTATED', httpStatus: 409 });

      const otpV2 = await getCustomerOrderOtpService(
        customerAId,
        orderId,
        rotatedCtx({ now: new Date(tRegen1.getTime() + 6_000) }),
      );
      expect(otpV2.result.codeVersion).toBe(2);

      // Expired check (>30 min after regen1)
      await expect(
        verifyDeliveryOtpAndCompleteService(
          courierId,
          assignmentId,
          {
            code: otpV2.result.code,
            expectedVersion: started.result.assignment!.version,
          },
          rotatedCtx({
            idempotencyKey: 'stage14-verify-expired-001',
            now: new Date(tRegen1.getTime() + 31 * 60_000),
          }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_EXPIRED', httpStatus: 409 });

      // Regenerate up to maxRegenerations (2, 3), then 4th hits OTP_REGENERATION_LIMIT_REACHED
      const tRegen2 = new Date(tRegen1.getTime() + 65_000);
      await regenerateCustomerOrderOtpService(
        customerAId,
        orderId,
        {},
        rotatedCtx({ idempotencyKey: 'stage14-regen-ok-002', now: tRegen2 }),
      );
      const tRegen3 = new Date(tRegen2.getTime() + 65_000);
      await regenerateCustomerOrderOtpService(
        customerAId,
        orderId,
        {},
        rotatedCtx({ idempotencyKey: 'stage14-regen-ok-003', now: tRegen3 }),
      );
      const tRegen4 = new Date(tRegen3.getTime() + 65_000);
      await expect(
        regenerateCustomerOrderOtpService(
          customerAId,
          orderId,
          {},
          rotatedCtx({ idempotencyKey: 'stage14-regen-limit-004', now: tRegen4 }),
        ),
      ).rejects.toMatchObject({ code: 'OTP_REGENERATION_LIMIT_REACHED', httpStatus: 429 });

      // Final valid v4 code completes Stripe prepaid order cleanly without changing Stripe Paid payment attempt
      const otpV4 = await getCustomerOrderOtpService(
        customerAId,
        orderId,
        rotatedCtx({ now: new Date(tRegen3.getTime() + 5_000) }),
      );
      expect(otpV4.result.codeVersion).toBe(4);

      const stripeCompleted = await verifyDeliveryOtpAndCompleteService(
        courierId,
        assignmentId,
        {
          code: otpV4.result.code,
          expectedVersion: started.result.assignment!.version,
        },
        rotatedCtx({
          idempotencyKey: 'stage14-stripe-verify-ok-001',
          now: new Date(tRegen3.getTime() + 10_000),
        }),
      );
      expect(stripeCompleted.result.order.orderStatus).toBe('Delivered');
      expect(stripeCompleted.result.order.paymentStatus).toBe('Paid');
      expect(stripeCompleted.result.assignment?.status).toBe('Completed');

      const attemptsAfter = await PaymentAttemptModel.find({
        orderId: new Types.ObjectId(orderId),
      }).lean();
      expect(attemptsAfter).toHaveLength(1);
      expect(attemptsAfter[0]?.status).toBe('Paid');
    });
  },
);
