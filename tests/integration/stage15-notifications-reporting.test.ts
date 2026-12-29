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
  cancelCustomerOrderService,
  claimCourierAssignmentService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  dispatchAdminOrderService,
  failCourierDeliveryService,
  getAdminDashboardReportService,
  getCourierEarningsReportService,
  getCustomerOrderOtpService,
  getUserUnreadNotificationCountService,
  inviteStaff,
  listAdminCourierEarningsService,
  listUserNotificationsService,
  markUserNotificationReadService,
  pickupCourierAssignmentService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  resolveAdminFailureService,
  revokeAdminAssignmentService,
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
  explainReportingQueryPlans,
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

const TEST_HMAC_KEY = 'stage15-test-hmac-key-material-32chars';
const TEST_ENC_KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_OTP_HMAC_V1 = 'stage15-otp-hmac-key-v1-32chars-ok';
const TEST_WEBHOOK_SECRET = ['whsec', 'stage15', 'test', 'secret', '0123456789'].join('_');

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
  private seq = 500;
  private readonly verifierStripe = new Stripe(
    ['sk', 'test', 'stage15verifier0123456789'].join('_'),
    { apiVersion: '2026-11-18.endive' },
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
    const sessionId = `cs_test_qc15_${nextSeq}`;
    const piId = `pi_test_qc15_${nextSeq}`;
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
    const updated: VerifiedStripeCheckoutSession = {
      ...found,
      status: found.paymentStatus === 'paid' ? found.status : 'expired',
    };
    this.sessions.set(sessionId, updated);
    return Promise.resolve(updated);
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
    const refund: VerifiedStripeRefund = {
      id: `re_test_qc15_${nextSeq}`,
      status: 'succeeded',
      amount: input.amountMinor,
      currency: 'INR',
      paymentIntentId: input.paymentIntentId ?? null,
      chargeId: input.chargeId ?? null,
      failureReason: null,
      livemode: false,
      metadata: input.metadata,
    };

    this.refunds.set(refund.id, refund);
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
      const publicId = `${input.folder}/s15-item-${n}`;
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

describeLiveReplicaSet('Stage 15 Live Replica-Set Notifications, Reporting & Indexes', () => {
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

  async function seedActorsAndCatalog() {
    clearCapturedAccountMessages();
    const ctx = makeIdentityContext();

    const adminBootstrap = await bootstrapInitialAdmin({
      email: 'admin.stage15@quickcart.test',
      password: 'AdminPassword15!',
      name: 'Stage 15 Admin',
      phone: '+919900112215',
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
        courierPayoutMinor: 4500,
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
          stripeSecretKey: ['sk', 'test', 'dummy_stage15_key'].join('_'),
          stripeWebhookSecret: TEST_WEBHOOK_SECRET,
        },
        correlationId: ctx.correlationId,
      },
    );

    await registerCustomer(
      {
        email: 'cust-a.stage15@quickcart.test',
        password: 'CustomerPassword15!',
        name: 'Customer Alpha',
      },
      ctx,
    );
    await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
    const custADoc = await UserModel.findOne({
      normalizedEmail: 'cust-a.stage15@quickcart.test',
    }).lean();
    const customerAId = custADoc!._id.toHexString();
    await updateOwnProfile(
      customerAId,
      { name: 'Customer Alpha', phone: '+919876543215', expectedVersion: custADoc!.version },
      ctx,
    );
    await sendPhoneVerificationCode(customerAId, ctx);
    await verifyPhoneCode(customerAId, { code: extractOtpFromLastSms() }, ctx);

    await registerCustomer(
      {
        email: 'cust-b.stage15@quickcart.test',
        password: 'CustomerPassword15!',
        name: 'Customer Beta',
      },
      ctx,
    );
    await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
    const custBDoc = await UserModel.findOne({
      normalizedEmail: 'cust-b.stage15@quickcart.test',
    }).lean();
    const customerBId = custBDoc!._id.toHexString();
    await updateOwnProfile(
      customerBId,
      { name: 'Customer Beta', phone: '+919876543216', expectedVersion: custBDoc!.version },
      ctx,
    );
    await sendPhoneVerificationCode(customerBId, ctx);
    await verifyPhoneCode(customerBId, { code: extractOtpFromLastSms() }, ctx);

    await inviteStaff(
      adminId,
      { email: 'courier.stage15@quickcart.test', name: 'Courier Ravi', role: 'delivery' },
      'invite-courier-stage15-0001',
      ctx,
    );
    await activateStaffByInvite(
      {
        token: extractTokenFromLastEmail(),
        name: 'Courier Ravi',
        phone: '+919811112215',
        password: 'CourierPassword15!',
      },
      ctx,
    );
    const courierDoc = await UserModel.findOne({
      normalizedEmail: 'courier.stage15@quickcart.test',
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
      { name: 'Fresh Staples', sortOrder: 1 },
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
        name: 'Sonamasuri Rice 5kg',
        sku: 'RICE-5KG-S15',
        categoryId: cat.id,
        unit: '1 bag',
        priceMinor: 25000,
        initialOnHand: 30,
        lowStockThreshold: 5,
        isActive: true,
        imageUploadRef: media.uploadRef,
      },
      {
        correlationId: ctx.correlationId,
        uploadRefHmacKey: TEST_HMAC_KEY,
        idempotencyKey: 'stage15-seed-rice-0001',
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

  it('maintains idempotent persistent notifications, outbox events, cross-user 404 isolation, and safe reporting reconciliation', async () => {
    const { adminId, customerAId, customerBId, courierId, productId } =
      await seedActorsAndCatalog();
    await runAllMigrations();

    const cid = resolveCorrelationId('stage15-integration');
    const t0 = new Date('2026-12-12T10:00:00.000Z');

    // Order 1 (COD Delivered inside 2026-12-12 IST -> completes with courierPayoutMinor=4500)
    const quote1 = await quoteCheckout(
      customerAId,
      {
        items: [{ productId, quantity: 2 }],
        deliveryAddress: DELIVERY_ADDRESS,
        deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
        contactPhone: '+919876543215',
        paymentMethod: 'cod',
      },
      {
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        now: t0,
      },
    );
    const created1 = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote1), {
      correlationId: cid,
      idempotencyKey: 'idem-s15-o1',
      checkoutQuoteHmacKey: TEST_HMAC_KEY,
      quoteTtlSeconds: 300,
      stripeProviderReady: true,
      appOrigin: 'http://localhost:3000',
      stripeGateway,
      now: t0,
    });
    const order1 = created1.result.order;

    const prep1 = await prepareAdminOrderService(
      adminId,
      order1.id,
      { expectedVersion: order1.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-prep1', now: t0 },
    );
    const ready1 = await readyAdminOrderService(
      adminId,
      order1.id,
      { expectedVersion: prep1.result.order.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-ready1', now: t0 },
    );
    const disp1 = await dispatchAdminOrderService(
      adminId,
      order1.id,
      { expectedVersion: ready1.result.order.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-disp1', now: t0 },
    );

    const assign1Id = disp1.result.assignment!.id;
    const claimed1 = await claimCourierAssignmentService(
      courierId,
      assign1Id,
      { expectedVersion: disp1.result.assignment!.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-claim1', now: t0 },
    );

    await revokeAdminAssignmentService(
      adminId,
      assign1Id,
      {
        expectedVersion: claimed1.result.assignment.version,
        reason: 'Testing Stage 15 revocation',
      },
      { correlationId: cid, idempotencyKey: 'idem-s15-revoke1', now: t0 },
    );

    const courierNoticesAfterRevoke = await listUserNotificationsService(courierId, {
      type: 'dispatch.assignment_revoked',
    });
    expect(courierNoticesAfterRevoke.items).toHaveLength(1);
    expect(courierNoticesAfterRevoke.items[0]?.body).not.toMatch(/\+\d{8,15}|otp/i);

    const o1AfterRevoke = await OrderModel.findById(order1.id).lean();
    const disp2 = await dispatchAdminOrderService(
      adminId,
      order1.id,
      { expectedVersion: o1AfterRevoke!.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-disp2', now: t0 },
    );
    const assign2Id = disp2.result.assignment!.id;
    const claimed2 = await claimCourierAssignmentService(
      courierId,
      assign2Id,
      { expectedVersion: disp2.result.assignment!.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-claim2', now: t0 },
    );
    const picked2 = await pickupCourierAssignmentService(
      courierId,
      assign2Id,
      { expectedVersion: claimed2.result.assignment.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-pickup2', now: t0 },
    );
    const started2 = await startCourierTripService(
      courierId,
      assign2Id,
      { expectedVersion: picked2.result.assignment!.version },
      makeDispatchOtpCtx({ correlationId: cid, idempotencyKey: 'idem-s15-start2', now: t0 }),
    );

    const otpView = await getCustomerOrderOtpService(
      customerAId,
      order1.id,
      makeDispatchOtpCtx({ correlationId: cid, now: t0 }),
    );
    await verifyDeliveryOtpAndCompleteService(
      courierId,
      assign2Id,
      {
        code: otpView.result.code,
        expectedVersion: started2.result.assignment!.version,
        codCollected: true,
        collectedAmountMinor: order1.pricing.totalMinor,
      },
      makeDispatchOtpCtx({ correlationId: cid, idempotencyKey: 'idem-s15-deliver2', now: t0 }),
    );

    const custUnreadBefore = await getUserUnreadNotificationCountService(customerAId);
    expect(custUnreadBefore.unreadCount).toBeGreaterThanOrEqual(4);

    const custListAll = await listUserNotificationsService(customerAId, { limit: 2 });
    expect(custListAll.items).toHaveLength(2);
    expect(custListAll.meta.nextCursor).toBeTruthy();

    const custPage2 = await listUserNotificationsService(customerAId, {
      limit: 2,
      cursor: custListAll.meta.nextCursor!,
    });
    expect(custPage2.items.length).toBeGreaterThan(0);

    const targetNotifId = custListAll.items[0]!.id;
    await expect(markUserNotificationReadService(customerBId, targetNotifId)).rejects.toMatchObject(
      { httpStatus: 404, code: 'NOT_FOUND' },
    );
    await expect(
      markUserNotificationReadService(customerAId, new Types.ObjectId().toHexString()),
    ).rejects.toMatchObject({ httpStatus: 404, code: 'NOT_FOUND' });

    const firstReadTime = new Date('2026-12-12T10:15:00.000Z');
    const secondReadTime = new Date('2026-12-12T10:25:00.000Z');
    const read1 = await markUserNotificationReadService(customerAId, targetNotifId, firstReadTime);
    const read2 = await markUserNotificationReadService(customerAId, targetNotifId, secondReadTime);
    expect(read1.readAt).toBe(firstReadTime.toISOString());
    expect(read2.readAt).toBe(firstReadTime.toISOString());

    const notifOutboxCount = await EventOutboxModel.countDocuments({
      eventType: 'notifications.created',
    });
    expect(notifOutboxCount).toBeGreaterThanOrEqual(5);

    // Order 2: Stripe Paid & Cancelled with Succeeded Refund on 2026-12-12 IST
    const t2 = new Date('2026-12-12T11:00:00.000Z');
    const quote2 = await quoteCheckout(
      customerAId,
      {
        items: [{ productId, quantity: 1 }],
        deliveryAddress: DELIVERY_ADDRESS,
        deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
        contactPhone: '+919876543215',
        paymentMethod: 'stripe',
      },
      {
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        now: t2,
      },
    );
    const created2 = await createCheckoutOrder(customerAId, toOrderSubmitInputFromQuote(quote2), {
      correlationId: cid,
      idempotencyKey: 'idem-s15-o2',
      checkoutQuoteHmacKey: TEST_HMAC_KEY,
      quoteTtlSeconds: 300,
      stripeProviderReady: true,
      appOrigin: 'http://localhost:3000',
      stripeGateway,
      now: t2,
    });
    const order2 = created2.result.order;
    const attempt2 = await PaymentAttemptModel.findOne({ orderId: order2.id }).lean();
    stripeGateway.markSessionPaid(attempt2!.stripeSessionId!);
    await verifyAndSettleStripeAttempt({
      paymentAttemptId: attempt2!._id,
      stripeSessionId: attempt2!.stripeSessionId!,
      gateway: stripeGateway,
      source: 'reconcile',
      correlationId: cid,
      now: t2,
    });

    const o2Paid = await OrderModel.findById(order2.id).lean();
    await cancelCustomerOrderService(
      customerAId,
      order2.id,
      {
        reason: 'Changed mind before preparation',
        expectedVersion: o2Paid!.version,
      },
      { correlationId: cid, idempotencyKey: 'idem-s15-cancel2', now: t2 },
    );
    await RefundModel.updateOne(
      { orderId: order2.id },
      { $set: { status: 'Refunded', refundedAt: t2, stripeRefundId: 're_test_s15_2' } },
    );

    // Order 3: Paid at 18:45 UTC on 2026-12-12 -> 00:15 IST on 2026-12-13 + DeliveryFailed + Custody Resolved
    const t3 = new Date('2026-12-12T18:45:00.000Z');
    const quote3 = await quoteCheckout(
      customerBId,
      {
        items: [{ productId, quantity: 1 }],
        deliveryAddress: DELIVERY_ADDRESS,
        deliveryLocation: { type: 'Point', coordinates: [77.595, 12.972] },
        contactPhone: '+919876543216',
        paymentMethod: 'stripe',
      },
      {
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        now: t3,
      },
    );
    const created3 = await createCheckoutOrder(customerBId, toOrderSubmitInputFromQuote(quote3), {
      correlationId: cid,
      idempotencyKey: 'idem-s15-o3',
      checkoutQuoteHmacKey: TEST_HMAC_KEY,
      quoteTtlSeconds: 300,
      stripeProviderReady: true,
      appOrigin: 'http://localhost:3000',
      stripeGateway,
      now: t3,
    });
    const order3 = created3.result.order;
    const attempt3 = await PaymentAttemptModel.findOne({ orderId: order3.id }).lean();
    stripeGateway.markSessionPaid(attempt3!.stripeSessionId!);
    await verifyAndSettleStripeAttempt({
      paymentAttemptId: attempt3!._id,
      stripeSessionId: attempt3!.stripeSessionId!,
      gateway: stripeGateway,
      source: 'reconcile',
      correlationId: cid,
      now: t3,
    });

    const o3Paid = await OrderModel.findById(order3.id).lean();
    const prep3 = await prepareAdminOrderService(
      adminId,
      order3.id,
      { expectedVersion: o3Paid!.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-prep3', now: t3 },
    );
    const ready3 = await readyAdminOrderService(
      adminId,
      order3.id,
      { expectedVersion: prep3.result.order.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-ready3', now: t3 },
    );
    const disp3 = await dispatchAdminOrderService(
      adminId,
      order3.id,
      { expectedVersion: ready3.result.order.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-disp3', now: t3 },
    );
    const assign3Id = disp3.result.assignment!.id;
    const claimed3 = await claimCourierAssignmentService(
      courierId,
      assign3Id,
      { expectedVersion: disp3.result.assignment!.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-claim3', now: t3 },
    );
    const picked3 = await pickupCourierAssignmentService(
      courierId,
      assign3Id,
      { expectedVersion: claimed3.result.assignment.version },
      { correlationId: cid, idempotencyKey: 'idem-s15-pickup3', now: t3 },
    );
    const started3 = await startCourierTripService(
      courierId,
      assign3Id,
      { expectedVersion: picked3.result.assignment!.version },
      makeDispatchOtpCtx({ correlationId: cid, idempotencyKey: 'idem-s15-start3', now: t3 }),
    );

    const failed3 = await failCourierDeliveryService(
      courierId,
      assign3Id,
      {
        reasonType: 'CustomerUnreachable',
        notes: 'Customer did not answer gate buzzer',
        expectedVersion: started3.result.assignment!.version,
      },
      makeDispatchOtpCtx({ correlationId: cid, idempotencyKey: 'idem-s15-fail3', now: t3 }),
    );

    const adminFailNotices = await listUserNotificationsService(adminId, {
      type: 'dispatch.delivery_failed',
    });
    expect(adminFailNotices.items).toHaveLength(1);

    await resolveAdminFailureService(
      adminId,
      order3.id,
      {
        assignmentId: assign3Id,
        decision: 'Retry',
        reason: 'Customer called back, retrying',
        items: [{ productId, returnedSellableQty: 1, damagedQty: 0, missingQty: 0 }],
        expectedVersion: failed3.result.assignment!.version,
      },
      { correlationId: cid, idempotencyKey: 'idem-s15-resolve3', now: t3 },
    );

    const courierCustodyNotices = await listUserNotificationsService(courierId, {
      type: 'dispatch.custody_resolved',
    });
    expect(courierCustodyNotices.items).toHaveLength(1);

    // Raise StoreSettings.courierPayoutMinor from 4500 to 7000 AFTER delivery; Order 1 must stay 4500
    const currentStore = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean();
    await updateAdminStoreSettings(
      adminId,
      { courierPayoutMinor: 7000, expectedVersion: currentStore!.version },
      {
        config: {
          stripeSecretKey: ['sk', 'test', 'dummy_stage15_key'].join('_'),
          stripeWebhookSecret: TEST_WEBHOOK_SECRET,
        },
        correlationId: cid,
      },
    );

    const dashDec12 = await getAdminDashboardReportService(
      adminId,
      { from: '2026-12-12', to: '2026-12-12' },
      { now: t3 },
    );
    expect(dashDec12.completedGrossMinor).toBe(order1.pricing.totalMinor);
    expect(dashDec12.codCollectedMinor).toBe(order1.pricing.totalMinor);
    expect(dashDec12.onlineReceiptsMinor).toBe(order2.pricing.totalMinor);
    expect(dashDec12.refundsMinor).toBe(order2.pricing.totalMinor);
    expect(dashDec12.netReceiptsMinor).toBe(
      order1.pricing.totalMinor + order2.pricing.totalMinor - order2.pricing.totalMinor,
    );
    expect(dashDec12.courierEarnedMinor).toBe(4500);

    const courierEarnings = await getCourierEarningsReportService(courierId, {
      from: '2026-12-12',
      to: '2026-12-12',
    });
    expect(courierEarnings.report.completedCount).toBe(1);
    expect(courierEarnings.report.totalEarningsMinor).toBe(4500);
    expect(courierEarnings.report.history).toHaveLength(1);
    expect(courierEarnings.report.history[0]?.courierPayoutMinor).toBe(4500);

    const adminCourierBreakdown = await listAdminCourierEarningsService(adminId, {
      from: '2026-12-12',
      to: '2026-12-12',
      sort: 'earned_desc',
    });
    expect(adminCourierBreakdown.items).toHaveLength(1);
    expect(adminCourierBreakdown.items[0]?.earnedMinor).toBe(4500);

    await expect(
      getAdminDashboardReportService(customerAId, { from: '2026-12-12', to: '2026-12-12' }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });
    await expect(
      getCourierEarningsReportService(customerAId, { from: '2026-12-12', to: '2026-12-12' }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    const plans = await explainReportingQueryPlans({
      startUtc: new Date('2026-12-11T18:30:00.000Z'),
      endUtcExclusive: new Date('2026-12-12T18:30:00.000Z'),
      courierId,
    });
    expect(plans.ordersDelivered).toBeTruthy();
    expect(plans.stripePaid).toBeTruthy();
    expect(plans.refundsRefunded).toBeTruthy();
    expect(plans.assignmentsCompleted).toBeTruthy();
    expect(plans.courierAssignments).toBeTruthy();
  });
});
