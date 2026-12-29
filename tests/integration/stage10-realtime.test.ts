import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  applyRealtimeOrderEventToState,
  createOrderTrackingState,
  reconcileRestSnapshotWithBufferedEvents,
  resolveCorrelationId,
  toOrderSubmitInputFromQuote,
  type AccessRevokedEventPayload,
  type DeliveryAddress,
  type OrderStatusUpdatedEventPayload,
} from '@quickcart/contracts';
import {
  bootstrapInitialAdmin,
  confirmAdminOrderService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  generateEd25519SocketKeyPair,
  getCustomerOrderDetailService,
  issueSocketTokenService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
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
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

const TEST_HMAC_KEY = 'stage10-test-hmac-key-material-32chars';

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
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560025',
};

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

function makeIdentityContext(suffix: string): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(`corr-stage10-${suffix}`),
    clientIp: '127.0.0.1',
    dispatchNow: true,
  };
}

function extractTokenFromLastEmail(): string {
  const messages = getCapturedAccountMessages();
  const lastEmail = [...messages].reverse().find((msg) => msg.channel === 'email');
  const match = lastEmail?.body.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) {
    throw new Error('Could not extract email verification token');
  }
  return match[1];
}

function extractOtpFromLastSms(): string {
  const messages = getCapturedAccountMessages();
  const lastSms = [...messages].reverse().find((msg) => msg.channel === 'sms');
  const match = lastSms?.body.match(/\b(\d{6})\b/);
  if (!match?.[1]) {
    throw new Error('Could not extract 6-digit OTP');
  }
  return match[1];
}

async function clearStage10Collections(): Promise<void> {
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
    StoreSettingsModel.deleteMany({}).exec(),
    UserModel.deleteMany({}).exec(),
    UserSessionModel.deleteMany({}).exec(),
  ]);
  clearCapturedAccountMessages();
}

async function createVerifiedAdminAndStore(suffix: string): Promise<string> {
  await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  const adminRes = await bootstrapInitialAdmin({
    name: 'Stage10 Admin',
    email: `admin-s10-${suffix}@quickcart.local`,
    password: 'AdminPassword123!',
    phone: '+919876543210',
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(`corr-admin-${suffix}`),
  });
  const current = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean().exec();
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
      enabledPaymentMethods: ['cod'],
      courierPayoutMinor: 4000,
      reservationMinutes: 15,
      offerMinutes: 2,
      staleLocationSeconds: 60,
      expectedVersion: current!.version,
    },
    {
      config: {},
      correlationId: resolveCorrelationId(`corr-settings-${suffix}`),
    },
  );
  return adminRes.userId;
}

async function createCustomerWithSession(suffix: string, phone: string) {
  const email = `cust-s10-${suffix}@example.com`;
  await registerCustomer(
    { name: `Customer ${suffix}`, email, password: 'CustomerPass123!' },
    makeIdentityContext(`reg-${suffix}`),
  );
  await verifyEmailByToken(
    { token: extractTokenFromLastEmail() },
    makeIdentityContext(`email-${suffix}`),
  );
  const userDoc = await UserModel.findOne({ normalizedEmail: email.toLowerCase() }).lean().exec();
  const userId = userDoc!._id.toHexString();
  await updateOwnProfile(
    userId,
    { name: `Customer ${suffix}`, phone, expectedVersion: userDoc!.version },
    makeIdentityContext(`profile-${suffix}`),
  );
  await sendPhoneVerificationCode(userId, makeIdentityContext(`otp-send-${suffix}`));
  await verifyPhoneCode(
    userId,
    { code: extractOtpFromLastSms() },
    makeIdentityContext(`otp-verify-${suffix}`),
  );

  const sessionId = `sess_s10_${suffix}_${Date.now()}`;
  await UserSessionModel.create({
    sessionId,
    userId: userDoc!._id,
    sessionVersion: userDoc!.sessionVersion,
    expiresAt: new Date(Date.now() + 3600_000),
    revokedAt: null,
    lastSeenAt: new Date(),
  });

  return {
    userId,
    sessionId,
    sessionVersion: userDoc!.sessionVersion,
  };
}

function connectClient(url: string, token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(url, {
      path: '/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: 3000,
      auth: { token },
      extraHeaders: { Origin: 'http://localhost:3000' },
    });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.disconnect();
      reject(err);
    });
    socket.connect();
  });
}

async function waitForCondition(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('Timed out waiting for async realtime delivery condition');
}

describeLiveReplicaSet(
  'Stage 10 End-to-End Realtime Outbox Worker, Order Isolation & REST Recovery (Live MongoDB Replica Set)',
  () => {
    let realtimeHandle: RealtimeServerHandle | null = null;
    const sockets: Socket[] = [];

    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI);
      await runAllMigrations();
    });

    afterAll(async () => {
      await clearStage10Collections();
      await disconnectFromDatabase();
    });

    beforeEach(async () => {
      await clearStage10Collections();
    });

    afterEach(async () => {
      while (sockets.length > 0) {
        sockets.pop()?.disconnect();
      }
      if (realtimeHandle) {
        await realtimeHandle.shutdown('TEST_CLEANUP');
        realtimeHandle = null;
      }
    });

    it('delivers Confirmed -> Preparing live to owning customer only, recovers ReadyForPickup after disconnect via REST, and handles session revocation', async () => {
      const keys = generateEd25519SocketKeyPair();
      const adminId = await createVerifiedAdminAndStore('flow');
      const custA = await createCustomerWithSession('a', '+919876543211');
      const custB = await createCustomerWithSession('b', '+919876543212');

      const cat = await createAdminCategory(
        adminId,
        { name: 'Stage10 Dairy', sortOrder: 1 },
        { correlationId: resolveCorrelationId('corr-s10-cat') },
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
          correlationId: resolveCorrelationId('corr-s10-media'),
        },
      );
      const prod = await createAdminProduct(
        adminId,
        {
          sku: 'SKU-S10-MILK',
          name: 'Stage10 Fresh Milk',
          description: 'Fresh milk 1L',
          categoryId: cat.id,
          unit: '1 L',
          priceMinor: 15000,
          imageUploadRef: media.uploadRef,
          initialOnHand: 5,
          isActive: true,
        },
        {
          correlationId: resolveCorrelationId('corr-s10-prod'),
          uploadRefHmacKey: TEST_HMAC_KEY,
          idempotencyKey: 'idem-s10-prod-001',
        },
      );

      const quote = await quoteCheckout(
        custA.userId,
        {
          items: [{ productId: prod.product.id, quantity: 1 }],
          paymentMethod: 'cod',
          deliveryAddress: DELIVERY_ADDRESS,
          deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
          contactPhone: '+919876543211',
        },
        { checkoutQuoteHmacKey: TEST_HMAC_KEY },
      );
      const placed = await createCheckoutOrder(custA.userId, toOrderSubmitInputFromQuote(quote), {
        correlationId: resolveCorrelationId('corr-s10-place'),
        idempotencyKey: 'idem-s10-place-001',
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
      });
      const orderId = placed.result.order.id;

      await confirmAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 0 },
        {
          correlationId: resolveCorrelationId('corr-s10-confirm'),
          idempotencyKey: 'idem-s10-confirm-001',
        },
      );

      // Start realtime server with real leased EventOutbox worker + fast poll
      realtimeHandle = createRealtimeServer({
        listenPort: 0,
        enableDurableWorker: true,
        enableWebhookWorker: false,
        rawEnv: {
          ENVIRONMENT: 'test',
          NODE_ENV: 'test',
          PORT: '4000',
          MONGODB_URI: LIVE_MONGODB_URI,
          SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
          SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
          OUTBOX_POLL_INTERVAL_MS: '100',
          SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
        },
      });
      const { port } = await realtimeHandle.start();
      const socketUrl = `http://127.0.0.1:${port}`;

      const tokA = await issueSocketTokenService({
        session: {
          userId: custA.userId,
          sessionId: custA.sessionId,
          sessionVersion: custA.sessionVersion,
          role: 'customer',
          status: 'Active',
        },
        signingKey: keys.privateKeyPem,
      });
      const tokB = await issueSocketTokenService({
        session: {
          userId: custB.userId,
          sessionId: custB.sessionId,
          sessionVersion: custB.sessionVersion,
          role: 'customer',
          status: 'Active',
        },
        signingKey: keys.privateKeyPem,
      });

      const sockA = await connectClient(socketUrl, tokA.token);
      const sockB = await connectClient(socketUrl, tokB.token);
      sockets.push(sockA, sockB);

      const eventsA: OrderStatusUpdatedEventPayload[] = [];
      const eventsB: OrderStatusUpdatedEventPayload[] = [];
      sockA.on('order-status-updated', (e: OrderStatusUpdatedEventPayload) => eventsA.push(e));
      sockB.on('order-status-updated', (e: OrderStatusUpdatedEventPayload) => eventsB.push(e));

      let trackingState = createOrderTrackingState({
        orderId,
        status: 'Confirmed',
        version: 1,
        updatedAt: new Date().toISOString(),
      });

      // Mark already-committed initial outbox events processed before testing the live Preparing shift
      await waitForCondition(() => eventsA.some((e) => e.version === 1), 3000);

      // Admin transitions Confirmed -> Preparing
      await prepareAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 1 },
        {
          correlationId: resolveCorrelationId('corr-s10-prep'),
          idempotencyKey: 'idem-s10-prep-001',
        },
      );

      await waitForCondition(() =>
        eventsA.some((e) => e.status === 'Preparing' && e.version === 2),
      );
      expect(eventsB.filter((e) => e.orderId === orderId)).toHaveLength(0);

      const prepEvent = eventsA.find((e) => e.status === 'Preparing')!;
      trackingState = applyRealtimeOrderEventToState(trackingState, prepEvent).state;
      expect(trackingState.status).toBe('Preparing');
      expect(trackingState.version).toBe(2);

      // Customer A disconnects before ReadyForPickup transition
      sockA.disconnect();

      await readyAdminOrderService(
        adminId,
        orderId,
        { expectedVersion: 2 },
        {
          correlationId: resolveCorrelationId('corr-s10-ready'),
          idempotencyKey: 'idem-s10-ready-001',
        },
      );

      // Customer A reconnects and recovers authoritative ReadyForPickup state via REST
      const freshTokA = await issueSocketTokenService({
        session: {
          userId: custA.userId,
          sessionId: custA.sessionId,
          sessionVersion: custA.sessionVersion,
          role: 'customer',
          status: 'Active',
        },
        signingKey: keys.privateKeyPem,
      });
      const sockAReconnect = await connectClient(socketUrl, freshTokA.token);
      sockets.push(sockAReconnect);

      const restReceipt = await getCustomerOrderDetailService(custA.userId, orderId);
      const reconciled = reconcileRestSnapshotWithBufferedEvents({
        restSnapshot: {
          orderId: restReceipt.id,
          status: restReceipt.orderStatus,
          version: restReceipt.version,
          updatedAt: restReceipt.updatedAt,
        },
        currentState: trackingState,
        bufferedEvents: [],
      });
      expect(reconciled.state.status).toBe('ReadyForPickup');
      expect(reconciled.state.version).toBe(3);
      expect(eventsB.filter((e) => e.orderId === orderId)).toHaveLength(0);

      // Revoke Customer A session -> server evicts connected socket with access-revoked
      const revocations: AccessRevokedEventPayload[] = [];
      sockAReconnect.on('access-revoked', (p: AccessRevokedEventPayload) => revocations.push(p));

      await UserSessionModel.updateOne(
        { sessionId: custA.sessionId },
        { $set: { revokedAt: new Date() } },
      ).exec();

      const evicted = await realtimeHandle.socketRuntime.revalidateConnectedSockets();
      expect(evicted).toBe(1);
      await waitForCondition(() => revocations.length === 1 && !sockAReconnect.connected, 2000);
      expect(revocations[0]?.reason).toBe('session_revoked');
    });
  },
);
