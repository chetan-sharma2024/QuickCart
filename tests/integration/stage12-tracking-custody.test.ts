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
  cancelAdminOrderService,
  claimCourierAssignmentService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  decryptDeliveryOtpCode,
  dispatchAdminOrderService,
  failCourierDeliveryService,
  getAdminOrderDetailService,
  getCourierActiveOrderService,
  getOrderTrackingService,
  inviteStaff,
  pickupCourierAssignmentService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  resolveAdminFailureService,
  sendPhoneVerificationCode,
  startCourierTripService,
  updateAdminStoreSettings,
  updateCourierAvailabilityService,
  updateOwnProfile,
  uploadValidatedMedia,
  verifyAndSettleStripeAttempt,
  verifyDeliveryOtpCode,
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
  AssignmentDeclineModel,
  AuditLogModel,
  CategoryModel,
  DeliveryAssignmentModel,
  DeliveryOtpModel,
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
  getStage12IndexManifest,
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

const TEST_HMAC_KEY = 'stage12-test-hmac-key-material-32chars';
const TEST_OTP_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_OTP_HMAC_KEY = 'stage12-otp-hmac-key-material-32chars';
const TEST_WEBHOOK_SECRET = ['whsec', 'stage12', 'test', 'secret', '0123456789'].join('_');

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: TEST_HMAC_KEY,
  accountMessageEncryptionKey: TEST_OTP_ENC_KEY,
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
  line1: '88 Indiranagar 100ft Rd',
  line2: 'Suite 3',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560038',
  deliveryInstructions: 'Leave with security if unavailable',
};

class InMemoryStripeGateway implements StripePaymentTransport {
  public sessions = new Map<string, VerifiedStripeCheckoutSession>();
  public sessionsByIdemKey = new Map<string, VerifiedStripeCheckoutSession>();
  public paymentIntents = new Map<string, VerifiedStripePaymentIntent>();
  public refunds = new Map<string, VerifiedStripeRefund>();
  public refundsByIdemKey = new Map<string, VerifiedStripeRefund>();
  private seq = 200;
  private readonly verifierStripe = new Stripe(
    ['sk', 'test', 'stage12verifier0123456789'].join('_'),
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
    const sessionId = `cs_test_qc12_${nextSeq}`;
    const piId = `pi_test_qc12_${nextSeq}`;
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
    const refundId = `re_test_qc12_${nextSeq}`;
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

function makeIdentityContext(): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(undefined),
    clientIp: '127.0.0.1',
    dispatchNow: true,
  };
}

function makeMediaTransport(): CloudinaryMediaTransport {
  let seq = 1;
  return {
    uploadImage: (input) => {
      const n = seq++;
      const publicId = `${input.folder}/s12-item-${n}`;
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

async function seedStoreAndActors() {
  clearCapturedAccountMessages();
  const ctx = makeIdentityContext();

  const adminBootstrap = await bootstrapInitialAdmin({
    email: 'admin.stage12@quickcart.test',
    password: 'AdminPassword123!',
    name: 'Stage 12 Admin',
    phone: '+919900112212',
    config: TEST_IDENTITY_CONFIG,
    correlationId: ctx.correlationId,
  });
  const adminUser = await UserModel.findById(adminBootstrap.userId).lean();
  await UserModel.updateOne(
    { _id: adminUser!._id },
    { $set: { emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() } },
  );
  const adminId = adminUser!._id.toHexString();

  await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  const currentStore = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean();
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
      offerMinutes: 5,
      staleLocationSeconds: 30,
      businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        day,
        startMinute: 0,
        endMinute: 1440,
      })),
      expectedVersion: currentStore?.version ?? 0,
    },
    {
      config: {
        stripeSecretKey: ['sk', 'test', 'dummy_stage12_key'].join('_'),
        stripeWebhookSecret: TEST_WEBHOOK_SECRET,
      },
      correlationId: ctx.correlationId,
    },
  );

  await registerCustomer(
    {
      email: 'cust.stage12@quickcart.test',
      password: 'CustomerPassword123!',
      name: 'Stage 12 Customer',
    },
    ctx,
  );
  await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
  const custDoc = await UserModel.findOne({
    normalizedEmail: 'cust.stage12@quickcart.test',
  }).lean();
  const customerId = custDoc!._id.toHexString();
  await updateOwnProfile(
    customerId,
    { name: 'Stage 12 Customer', phone: '+919876543212', expectedVersion: custDoc!.version },
    ctx,
  );
  await sendPhoneVerificationCode(customerId, ctx);
  await verifyPhoneCode(customerId, { code: extractOtpFromLastSms() }, ctx);

  // Create courier
  await inviteStaff(
    adminId,
    { email: 'courier.stage12@quickcart.test', name: 'Courier Stage12', role: 'delivery' },
    'invite-courier-stage12-0001',
    ctx,
  );
  await activateStaffByInvite(
    {
      token: extractTokenFromLastEmail(),
      name: 'Courier Stage12',
      phone: '+919811112212',
      password: 'CourierPassword123!',
    },
    ctx,
  );
  const courierDoc = await UserModel.findOne({
    normalizedEmail: 'courier.stage12@quickcart.test',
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

  // Catalog item with bounded stock so replacement shortages can be tested cleanly
  const cat = await createAdminCategory(
    adminId,
    { name: 'Dairy & Bakery', sortOrder: 1 },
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
      name: 'A2 Whole Milk 1L',
      sku: 'MILK-1L-S12',
      categoryId: cat.id,
      unit: '1 L',
      priceMinor: 9000,
      initialOnHand: 3,
      lowStockThreshold: 1,
      isActive: true,
      imageUploadRef: media.uploadRef,
    },
    {
      correlationId: ctx.correlationId,
      uploadRefHmacKey: TEST_HMAC_KEY,
      idempotencyKey: 'stage12-seed-milk-0001',
    },
  );

  return { adminId, customerId, courierId, productId: createdProduct.product.id };
}

describeLiveReplicaSet(
  'Stage 12 MongoDB Replica-Set Integration: Pickup, Trip Start, Encrypted OTP, Failure & Custody Resolution',
  () => {
    let gateway: InMemoryStripeGateway;

    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI);
      await runAllMigrations();
    }, 60_000);

    afterAll(async () => {
      await disconnectFromDatabase();
    });

    beforeEach(async () => {
      gateway = new InMemoryStripeGateway();
      await Promise.all([
        UserModel.deleteMany({}),
        UserSessionModel.deleteMany({}),
        StoreSettingsModel.deleteMany({}),
        CategoryModel.deleteMany({}),
        GroceryItemModel.deleteMany({}),
        InventoryMovementModel.deleteMany({}),
        InventoryReservationModel.deleteMany({}),
        OrderModel.deleteMany({}),
        OrderStatusHistoryModel.deleteMany({}),
        PaymentAttemptModel.deleteMany({}),
        RefundModel.deleteMany({}),
        WebhookEventModel.deleteMany({}),
        DeliveryAssignmentModel.deleteMany({}),
        DeliveryOtpModel.deleteMany({}),
        AssignmentDeclineModel.deleteMany({}),
        EventOutboxModel.deleteMany({}),
        OperationJobModel.deleteMany({}),
        AuditLogModel.deleteMany({}),
      ]);
    });

    it('verifies Stage 12 index manifest idempotency and executes full pickup -> fail-on-start (503) -> encrypted trip start -> failure -> replacement shortage (409) -> retry -> second failure -> Stripe cancel resolution', async () => {
      const firstMig = await runAllMigrations();
      const secondMig = await runAllMigrations();
      const stage12Names = new Set(getStage12IndexManifest().map((spec) => spec.name));
      const appliedStage12Indexes = firstMig.indexes.filter((idx) => stage12Names.has(idx.name));
      expect(appliedStage12Indexes.length).toBeGreaterThanOrEqual(stage12Names.size);
      expect(secondMig.indexes.filter((idx) => idx.action === 'created')).toHaveLength(0);

      const { adminId, customerId, courierId, productId } = await seedStoreAndActors();
      const cid = resolveCorrelationId(undefined);
      const now = new Date();

      // 1. Place a Stripe-paid order for quantity = 2 (leaving unreserved stock = 1)
      const quote = await quoteCheckout(
        customerId,
        {
          items: [{ productId, quantity: 2 }],
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.61, 12.975] },
          contactPhone: '+919876543212',
          paymentMethod: 'stripe',
        },
        {
          checkoutQuoteHmacKey: TEST_HMAC_KEY,
          quoteTtlSeconds: 300,
          stripeProviderReady: true,
          now,
        },
      );

      const placed = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
        correlationId: cid,
        idempotencyKey: 'stage12-order-stripe-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 300,
        stripeProviderReady: true,
        appOrigin: 'http://localhost:3000',
        stripeGateway: gateway,
        now,
      });
      const orderId = placed.result.order.id;

      // Customer tracking blocked on Pending order (API-060 -> 404)
      await expect(getOrderTrackingService(customerId, 'customer', orderId)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });

      const attemptDoc = await PaymentAttemptModel.findById(placed.result.payment.paymentAttemptId)
        .lean()
        .exec();
      expect(attemptDoc?.stripeSessionId).toBeTruthy();
      gateway.markSessionPaid(attemptDoc!.stripeSessionId!);

      const settled = await verifyAndSettleStripeAttempt({
        paymentAttemptId: placed.result.payment.paymentAttemptId,
        stripeSessionId: attemptDoc!.stripeSessionId!,
        gateway,
        source: 'reconcile',
        correlationId: cid,
        now,
      });
      expect(settled.outcome).toBe('Confirmed');

      // Inventory onHand=1, reserved=0 after Stripe confirmation commit
      const afterConfirmItem = await GroceryItemModel.findById(productId).lean();
      expect(afterConfirmItem?.onHand).toBe(1);
      expect(afterConfirmItem?.reserved).toBe(0);

      const prep = await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 1 },
        { correlationId: cid, idempotencyKey: 'stage12-prepare-001' },
      );
      const ready = await readyAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: prep.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage12-ready-001' },
      );
      const dispatched = await dispatchAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: ready.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage12-dispatch-001' },
      );
      const claimed = await claimCourierAssignmentService(
        courierId,
        dispatched.result.assignment!.id,
        { expectedVersion: 0 },
        { correlationId: cid, idempotencyKey: 'stage12-claim-001' },
      );
      const assignment1Id = claimed.result.assignment.id;

      // 2. API-056 Pickup (Assigned -> PickedUp, custodyStatus: Held)
      const pickedUp = await pickupCourierAssignmentService(
        courierId,
        assignment1Id,
        { expectedVersion: claimed.result.assignment.version },
        { correlationId: cid, idempotencyKey: 'stage12-pickup-001' },
      );
      expect(pickedUp.result.order.orderStatus).toBe('PickedUp');
      expect(pickedUp.result.assignment?.custodyStatus).toBe('Held');

      // Admin cancel blocked once custody is Held
      await expect(
        cancelAdminOrderService(
          adminId,
          orderId,
          { reason: 'Attempt cancel after pickup', expectedVersion: pickedUp.result.order.version },
          { correlationId: cid, idempotencyKey: 'stage12-blocked-cancel-001' },
        ),
      ).rejects.toMatchObject({ code: 'CUSTODY_HELD' });

      // Tracking is inactive (pre-trip-start) for customer, courier, and admin
      const preTripTracking = await getOrderTrackingService(customerId, 'customer', orderId);
      expect(preTripTracking.connectionState).toBe('inactive');

      // 3. API-057 fails closed (503 UNAVAILABLE) when OTP keys are absent, rolling back cleanly
      await expect(
        startCourierTripService(
          courierId,
          assignment1Id,
          { expectedVersion: pickedUp.result.assignment!.version },
          { correlationId: cid, idempotencyKey: 'stage12-start-nokeys-001' },
        ),
      ).rejects.toMatchObject({ code: 'UNAVAILABLE', httpStatus: 503 });

      const stillPickedUp = await OrderModel.findById(orderId).lean();
      expect(stillPickedUp?.orderStatus).toBe('PickedUp');
      expect(
        await DeliveryOtpModel.countDocuments({ assignmentId: new Types.ObjectId(assignment1Id) }),
      ).toBe(0);

      // 4. API-057 succeeds with OTP keys, encrypts OTP without leaking plaintext, and replays idempotently
      const started = await startCourierTripService(
        courierId,
        assignment1Id,
        { expectedVersion: pickedUp.result.assignment!.version },
        {
          correlationId: cid,
          idempotencyKey: 'stage12-start-ok-001',
          otpEncryptionKey: TEST_OTP_ENC_KEY,
          otpHmacKey: TEST_OTP_HMAC_KEY,
          otpTtlMinutes: 180,
          otpMaxAttempts: 5,
        },
      );
      expect(started.result.order.orderStatus).toBe('OutForDelivery');

      const otpDoc = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignment1Id),
      })
        .select('+ciphertext +nonce +authTag +verifier')
        .lean();
      expect(otpDoc).toBeTruthy();
      expect(otpDoc?.invalidatedAt).toBeNull();
      const decryptedOtp = decryptDeliveryOtpCode({
        ciphertext: otpDoc!.ciphertext!,
        nonce: otpDoc!.nonce!,
        authTag: otpDoc!.authTag!,
        orderId,
        assignmentId: assignment1Id,
        customerId,
        codeVersion: otpDoc!.codeVersion,
        otpEncryptionKey: TEST_OTP_ENC_KEY,
      });
      expect(decryptedOtp).toMatch(/^\d{6}$/);
      expect(
        verifyDeliveryOtpCode({
          candidateCode: decryptedOtp,
          orderId,
          assignmentId: assignment1Id,
          codeVersion: otpDoc!.codeVersion,
          expectedVerifier: otpDoc!.verifier!,
          otpHmacKey: TEST_OTP_HMAC_KEY,
        }),
      ).toBe(true);
      expect(JSON.stringify(started.result)).not.toContain(decryptedOtp);

      const startReplayed = await startCourierTripService(
        courierId,
        assignment1Id,
        { expectedVersion: pickedUp.result.assignment!.version },
        {
          correlationId: cid,
          idempotencyKey: 'stage12-start-ok-001',
          otpEncryptionKey: TEST_OTP_ENC_KEY,
          otpHmacKey: TEST_OTP_HMAC_KEY,
        },
      );
      expect(startReplayed.replayed).toBe(true);
      expect(
        await DeliveryOtpModel.countDocuments({ assignmentId: new Types.ObjectId(assignment1Id) }),
      ).toBe(1);

      // 5. Simulate GPS update on assignment and verify API-060 active tracking + Order.version stability
      await DeliveryAssignmentModel.updateOne(
        { _id: new Types.ObjectId(assignment1Id) },
        {
          $set: {
            latestLocation: {
              type: 'Point',
              coordinates: [77.602, 12.972],
              accuracyMeters: 12,
              capturedAt: new Date(),
              acceptedAt: new Date(),
              sequence: 1,
              streamEpoch: 'stage12_test_epoch_1',
            },
          },
        },
      );
      const activeTrack = await getOrderTrackingService(customerId, 'customer', orderId);
      expect(activeTrack.connectionState).toBe('active');
      expect(activeTrack.latestLocation?.lat).toBeCloseTo(12.972, 4);
      expect(activeTrack.orderVersion).toBe(started.result.order.version);

      // 6. API-058 Fail delivery -> clears latestLocation, invalidates OTP, retains courier lock, strips customer PII on API-053
      const failed = await failCourierDeliveryService(
        courierId,
        assignment1Id,
        {
          reasonType: 'CustomerUnavailable',
          notes: 'Door locked and unanswered x3',
          expectedVersion: started.result.assignment!.version,
        },
        { correlationId: cid, idempotencyKey: 'stage12-fail-001' },
      );
      expect(failed.result.order.orderStatus).toBe('DeliveryFailed');
      expect(failed.result.assignment?.status).toBe('Failed');

      const failedAssignmentDoc = await DeliveryAssignmentModel.findById(assignment1Id).lean();
      expect(failedAssignmentDoc?.isActive).toBe(false);
      expect(failedAssignmentDoc?.latestLocation).toBeNull();

      const invalidatedOtp = await DeliveryOtpModel.findOne({
        assignmentId: new Types.ObjectId(assignment1Id),
      }).lean();
      expect(invalidatedOtp?.invalidatedAt).toBeInstanceOf(Date);

      const lockedActive = await getCourierActiveOrderService(courierId);
      expect(lockedActive.order).toBeNull();
      expect(lockedActive.custodyResolutionPending).toBe(true);
      expect(JSON.stringify(lockedActive)).not.toContain('88 Indiranagar');
      expect(JSON.stringify(lockedActive)).not.toContain('+919876543212');

      // Courier sees tracking -> 404 after failure; customer sees ended tracking without latestLocation
      await expect(getOrderTrackingService(courierId, 'delivery', orderId)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      const endedCustomerTrack = await getOrderTrackingService(customerId, 'customer', orderId);
      expect(endedCustomerTrack.connectionState).toBe('ended');
      expect(endedCustomerTrack.latestLocation).toBeNull();

      // 7. API-049 Retry with damagedQty = 2 fails with 409 REPLACEMENT_STOCK_UNAVAILABLE (only 1 unreserved available!)
      await expect(
        resolveAdminFailureService(
          adminId,
          orderId,
          {
            assignmentId: assignment1Id,
            decision: 'Retry',
            items: [
              {
                productId,
                returnedSellableQty: 0,
                damagedQty: 2,
                missingQty: 0,
              },
            ],
            reason: 'Both cartons crushed; check replacement stock',
            expectedVersion: failed.result.order.version,
          },
          { correlationId: cid, idempotencyKey: 'stage12-resolve-short-001' },
        ),
      ).rejects.toMatchObject({ code: 'REPLACEMENT_STOCK_UNAVAILABLE', httpStatus: 409 });

      // Confirm rollback kept order in DeliveryFailed & courier still locked
      const stillFailedOrder = await OrderModel.findById(orderId).lean();
      expect(stillFailedOrder?.orderStatus).toBe('DeliveryFailed');

      // 8. Retry with returnedSellableQty=1, damagedQty=1 (needs only 1 replacement unit -> succeeds!)
      const resolvedRetry = await resolveAdminFailureService(
        adminId,
        orderId,
        {
          assignmentId: assignment1Id,
          decision: 'Retry',
          items: [
            {
              productId,
              returnedSellableQty: 1,
              damagedQty: 1,
              missingQty: 0,
            },
          ],
          reason: 'Replaced 1 damaged carton from shelf stock and cleared courier for retry',
          expectedVersion: failed.result.order.version,
        },
        { correlationId: cid, idempotencyKey: 'stage12-resolve-retry-001' },
      );
      expect(resolvedRetry.result.order.orderStatus).toBe('ReadyForPickup');
      const afterRetryItem = await GroceryItemModel.findById(productId).lean();
      expect(afterRetryItem?.onHand).toBe(0);

      // Courier lock released with zero payout
      const unlockedActive = await getCourierActiveOrderService(courierId);
      expect(unlockedActive.custodyResolutionPending).toBe(false);
      expect(unlockedActive.order).toBeNull();

      // 9. Second dispatch attempt -> Claim -> Pickup -> Fail directly from PickedUp -> Resolve Cancel (Stripe FailedDelivery refund + partial sellable restock + Damage ledger)
      const dispatch2 = await dispatchAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: resolvedRetry.result.order.version },
        { correlationId: cid, idempotencyKey: 'stage12-dispatch-002' },
      );
      const claim2 = await claimCourierAssignmentService(
        courierId,
        dispatch2.result.assignment!.id,
        { expectedVersion: 0 },
        { correlationId: cid, idempotencyKey: 'stage12-claim-002' },
      );
      const pickup2 = await pickupCourierAssignmentService(
        courierId,
        claim2.result.assignment.id,
        { expectedVersion: claim2.result.assignment.version },
        { correlationId: cid, idempotencyKey: 'stage12-pickup-002' },
      );
      const fail2 = await failCourierDeliveryService(
        courierId,
        claim2.result.assignment.id,
        {
          reasonType: 'VehicleIssue',
          notes: 'Van axle failure prior to trip start',
          expectedVersion: pickup2.result.assignment!.version,
        },
        { correlationId: cid, idempotencyKey: 'stage12-fail-002' },
      );

      const resolveCancel = await resolveAdminFailureService(
        adminId,
        orderId,
        {
          assignmentId: claim2.result.assignment.id,
          decision: 'Cancel',
          items: [
            {
              productId,
              returnedSellableQty: 1,
              damagedQty: 1,
              missingQty: 0,
            },
          ],
          reason: 'Cancel after second failure: 1 carton intact, 1 damaged',
          expectedVersion: fail2.result.order.version,
        },
        { correlationId: cid, idempotencyKey: 'stage12-resolve-cancel-001' },
      );
      expect(resolveCancel.result.order.orderStatus).toBe('Cancelled');
      expect(resolveCancel.result.order.paymentStatus).toBe('RefundPending');
      expect(resolveCancel.result.refund?.reasonType).toBe('FailedDelivery');

      const finalItem = await GroceryItemModel.findById(productId).lean();
      expect(finalItem?.onHand).toBe(1);

      const damageMovements = await InventoryMovementModel.find({
        orderId: new Types.ObjectId(orderId),
        type: 'Damage',
      }).lean();
      expect(damageMovements.length).toBeGreaterThanOrEqual(2);
      const cancelDamage = damageMovements.find(
        (m) => m.onHandDelta === 0 && m.reservedDelta === 0,
      );
      expect(cancelDamage).toBeTruthy();

      const adminBundle = await getAdminOrderDetailService(adminId, orderId);
      expect(adminBundle.refunds).toHaveLength(1);
      expect(adminBundle.refunds[0]?.reasonType).toBe('FailedDelivery');
    });
  },
);
