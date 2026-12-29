import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  resolveCorrelationId,
  toOrderSubmitInputFromQuote,
  type DeliveryAddress,
} from '@quickcart/contracts';
import {
  authorizeJoinOrderRoomService,
  bootstrapInitialAdmin,
  cancelAdminOrderService,
  claimCourierAssignmentService,
  confirmAdminOrderService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  declineCourierAssignmentService,
  dispatchAdminOrderService,
  expireDueDeliveryOffers,
  getAdminOrderDetailService,
  getCourierActiveOrderService,
  inviteStaff,
  activateStaffByInvite,
  listAdminDispatchService,
  listCourierOffersService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  revokeAdminAssignmentService,
  sendPhoneVerificationCode,
  updateAdminStoreSettings,
  updateCourierAvailabilityService,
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
  AssignmentDeclineModel,
  AuditLogModel,
  CategoryModel,
  DeliveryAssignmentModel,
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
  getStage11IndexManifest,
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

const TEST_HMAC_KEY = 'stage11-test-hmac-key-material-32chars';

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
  line1: '18 Residency Road Private Unit',
  line2: 'Floor 4',
  city: 'Bengaluru',
  state: 'Karnataka',
  postalCode: '560025',
  deliveryInstructions: 'Call customer at gate',
};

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
      const publicId = `${input.folder}/item-${n}`;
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

async function seedAdminCustomerAndStore() {
  clearCapturedAccountMessages();
  const ctx = makeIdentityContext();

  const adminBootstrap = await bootstrapInitialAdmin({
    email: 'admin.stage11@quickcart.test',
    password: 'AdminPassword123!',
    name: 'Stage 11 Admin',
    phone: '+919900112200',
    config: TEST_IDENTITY_CONFIG,
    correlationId: ctx.correlationId,
  });
  const adminUser = await UserModel.findById(adminBootstrap.userId).lean();
  if (!adminUser) {
    throw new Error('Admin missing after bootstrap.');
  }
  await UserModel.updateOne(
    { _id: adminUser._id },
    { $set: { emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() } },
  );
  const adminId = adminUser._id.toHexString();

  await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
  const currentStore = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean();
  await updateAdminStoreSettings(
    adminId,
    {
      name: 'QuickCart Bengaluru Central',
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      deliveryRadiusMeters: 10000,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      isOrderingEnabled: true,
      enabledPaymentMethods: ['cod'],
      minimumSubtotalMinor: 5000,
      deliveryFeeMinor: 2500,
      freeDeliveryThresholdMinor: 50000,
      courierPayoutMinor: 4500,
      offerMinutes: 5,
      businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
        day,
        startMinute: 0,
        endMinute: 1440,
      })),
      expectedVersion: currentStore?.version ?? 0,
    },
    { config: {}, correlationId: ctx.correlationId },
  );

  await registerCustomer(
    {
      email: 'cust.stage11@quickcart.test',
      password: 'CustomerPassword123!',
      name: 'Stage 11 Customer',
    },
    ctx,
  );
  await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
  const customerDoc = await UserModel.findOne({
    normalizedEmail: 'cust.stage11@quickcart.test',
  }).lean();
  const customerId = customerDoc!._id.toHexString();
  await updateOwnProfile(
    customerId,
    { name: 'Stage 11 Customer', phone: '+919876543210', expectedVersion: customerDoc!.version },
    ctx,
  );
  await sendPhoneVerificationCode(customerId, ctx);
  await verifyPhoneCode(customerId, { code: extractOtpFromLastSms() }, ctx);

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
      name: 'Basmati Rice 5kg',
      sku: 'RICE-5KG-S11',
      categoryId: cat.id,
      unit: '5 kg',
      priceMinor: 25000,
      initialOnHand: 20,
      lowStockThreshold: 3,
      isActive: true,
      imageUploadRef: media.uploadRef,
    },
    {
      correlationId: ctx.correlationId,
      uploadRefHmacKey: TEST_HMAC_KEY,
      idempotencyKey: 'stage11-create-product-0001',
    },
  );

  return { adminId, customerId, productId: createdProduct.product.id };
}

async function createVerifiedActiveCourier(params: {
  adminId: string;
  email: string;
  name: string;
  phone: string;
}): Promise<string> {
  const ctx = makeIdentityContext();
  await inviteStaff(
    params.adminId,
    {
      email: params.email,
      name: params.name,
      role: 'delivery',
    },
    `invite-${params.email}-0001`.padEnd(20, '0'),
    ctx,
  );
  await activateStaffByInvite(
    {
      token: extractTokenFromLastEmail(),
      name: params.name,
      password: 'CourierPassword123!',
      phone: params.phone,
    },
    ctx,
  );
  const courierDoc = await UserModel.findOne({ normalizedEmail: params.email }).lean();
  const courierId = courierDoc!._id.toHexString();
  await sendPhoneVerificationCode(courierId, ctx);
  await verifyPhoneCode(courierId, { code: extractOtpFromLastSms() }, ctx);
  await UserModel.updateOne({ _id: courierDoc!._id }, { $set: { lastSeenAt: new Date() } });
  return courierId;
}

async function createReadyCodOrder(adminId: string, customerId: string, productId: string) {
  const cid = resolveCorrelationId(undefined);
  const quote = await quoteCheckout(
    customerId,
    {
      items: [{ productId, quantity: 1 }],
      paymentMethod: 'cod',
      deliveryAddress: DELIVERY_ADDRESS,
      deliveryLocation: { type: 'Point', coordinates: [77.6011, 12.9716] },
      contactPhone: '+919876543210',
    },
    {
      checkoutQuoteHmacKey: TEST_HMAC_KEY,
      quoteTtlSeconds: 600,
      stripeProviderReady: false,
      now: new Date(),
    },
  );
  const orderRes = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
    correlationId: cid,
    idempotencyKey: `order-s11-${Types.ObjectId.createFromTime(Date.now()).toHexString()}-${Math.random().toString(16).slice(2, 10)}`,
    checkoutQuoteHmacKey: TEST_HMAC_KEY,
    quoteTtlSeconds: 600,
    stripeProviderReady: false,
    appOrigin: 'http://localhost:3000',
  });
  const orderId = orderRes.result.order.id;
  await confirmAdminOrderService(
    adminId,
    orderId,
    { expectedVersion: 0 },
    { correlationId: cid, idempotencyKey: `confirm-${orderId}-0001` },
  );
  await prepareAdminOrderService(
    adminId,
    orderId,
    { expectedVersion: 1 },
    { correlationId: cid, idempotencyKey: `prepare-${orderId}-0001` },
  );
  const readyRes = await readyAdminOrderService(
    adminId,
    orderId,
    { expectedVersion: 2 },
    { correlationId: cid, idempotencyKey: `ready-${orderId}-0001` },
  );
  return readyRes.result.order;
}

describeLiveReplicaSet(
  'Stage 11 Dispatch, Courier Eligibility, Concurrency & Revocation (Live Replica Set)',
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
        AssignmentDeclineModel.deleteMany({}),
        DeliveryAssignmentModel.deleteMany({}),
        WebhookEventModel.deleteMany({}),
        RefundModel.deleteMany({}),
        PaymentAttemptModel.deleteMany({}),
        InventoryReservationModel.deleteMany({}),
        InventoryMovementModel.deleteMany({}),
        OrderStatusHistoryModel.deleteMany({}),
        OrderModel.deleteMany({}),
        GroceryItemModel.deleteMany({}),
        CategoryModel.deleteMany({}),
        StoreSettingsModel.deleteMany({}),
        OperationJobModel.deleteMany({}),
        EventOutboxModel.deleteMany({}),
        AuditLogModel.deleteMany({}),
        UserSessionModel.deleteMany({}),
        UserModel.deleteMany({}),
      ]);
    });

    it('verifies Stage 11 index parity, dispatch/claim competition (RACE-01), lost-response denial after revocation, redispatch, and custody masks', async () => {
      // 1. Index manifest parity
      const manifest = getStage11IndexManifest();
      const modelByCollection = {
        deliveryassignments: DeliveryAssignmentModel,
        assignmentdeclines: AssignmentDeclineModel,
      } as const;
      for (const spec of manifest) {
        const existingIndexes = await modelByCollection[spec.collection].collection.indexes();
        const existingNames = new Set(existingIndexes.map((idx) => idx.name));
        expect(existingNames.has(spec.name)).toBe(true);
      }

      const { adminId, customerId, productId } = await seedAdminCustomerAndStore();
      const courier1Id = await createVerifiedActiveCourier({
        adminId,
        email: 'courier1.s11@quickcart.test',
        name: 'Courier Alpha',
        phone: '+919811111111',
      });
      const courier2Id = await createVerifiedActiveCourier({
        adminId,
        email: 'courier2.s11@quickcart.test',
        name: 'Courier Beta',
        phone: '+919822222222',
      });

      const order1 = await createReadyCodOrder(adminId, customerId, productId);
      const order2 = await createReadyCodOrder(adminId, customerId, productId);
      const cid = resolveCorrelationId(undefined);

      // 2. Dispatch API-046 idempotency + double-dispatch conflict
      const dispatchKey = 'dispatch-order1-key-0001';
      const d1 = await dispatchAdminOrderService(
        adminId,
        order1.id,
        { expectedVersion: order1.version },
        { correlationId: cid, idempotencyKey: dispatchKey },
      );
      expect(d1.replayed).toBe(false);
      expect(d1.result.assignment?.courierPayoutMinor).toBe(4500);
      const assignment1Id = d1.result.assignment!.id;

      const d1Replay = await dispatchAdminOrderService(
        adminId,
        order1.id,
        { expectedVersion: order1.version },
        { correlationId: cid, idempotencyKey: dispatchKey },
      );
      expect(d1Replay.replayed).toBe(true);
      expect(d1Replay.result.assignment?.id).toBe(assignment1Id);

      await expect(
        dispatchAdminOrderService(
          adminId,
          order1.id,
          { expectedVersion: d1.result.order.version },
          { correlationId: cid, idempotencyKey: 'dispatch-order1-double-0002' },
        ),
      ).rejects.toMatchObject({ code: 'ACTIVE_ASSIGNMENT_EXISTS' });

      // 3. Availability API-051 & non-PII offer list API-052 + Decline API-055
      const avail1 = await updateCourierAvailabilityService(courier1Id, {
        isAvailable: true,
        expectedVersion: 2,
      });
      expect(avail1.isAvailable).toBe(true);
      const avail2 = await updateCourierAvailabilityService(courier2Id, {
        isAvailable: true,
        expectedVersion: 2,
      });
      expect(avail2.isAvailable).toBe(true);

      const offersFor1 = await listCourierOffersService(courier1Id, { limit: 20 });
      expect(offersFor1.items).toHaveLength(1);
      const serialized = JSON.stringify(offersFor1.items[0]);
      expect(serialized).not.toContain('18 Residency Road Private Unit');
      expect(serialized).not.toContain('+919876543210');

      await declineCourierAssignmentService(courier1Id, assignment1Id);
      expect((await listCourierOffersService(courier1Id, { limit: 20 })).items).toHaveLength(0);
      expect((await listCourierOffersService(courier2Id, { limit: 20 })).items).toHaveLength(1);

      // Dispatch order2 as well for multi-courier and 1-courier-2-order tests
      const d2 = await dispatchAdminOrderService(
        adminId,
        order2.id,
        { expectedVersion: order2.version },
        { correlationId: cid, idempotencyKey: 'dispatch-order2-key-0001' },
      );
      const assignment2Id = d2.result.assignment!.id;

      // 4. RACE-01: 20 concurrent claim attempts on assignment1 across Courier 1 & Courier 2
      const claimPromises = Array.from({ length: 20 }, (_, i) => {
        const actor = i % 2 === 0 ? courier1Id : courier2Id;
        return claimCourierAssignmentService(
          actor,
          assignment1Id,
          { expectedVersion: 0 },
          {
            correlationId: cid,
            idempotencyKey: `race01-claim-${i}-${actor.slice(-6)}`.padEnd(20, '0'),
          },
        ).then(
          (ok) => ({ status: 'fulfilled' as const, actor, ok }),
          (err: unknown) => ({ status: 'rejected' as const, actor, err }),
        );
      });
      const claimResults = await Promise.all(claimPromises);
      const winners = claimResults.filter((r) => r.status === 'fulfilled');
      const losers = claimResults.filter((r) => r.status === 'rejected');
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(19);
      for (const loser of losers) {
        const err = loser.err as { httpStatus?: number; message?: string };
        expect(err.httpStatus).toBe(409);
        expect(JSON.stringify(err.message)).not.toContain('Courier Alpha');
        expect(JSON.stringify(err.message)).not.toContain('Courier Beta');
      }

      const winnerCourierId = winners[0]!.actor;
      const losingCourierId = winnerCourierId === courier1Id ? courier2Id : courier1Id;

      // Locked courier cannot toggle availability ON while active trip lock is held (API-051)
      const winnerUser = await UserModel.findById(winnerCourierId).lean();
      await expect(
        updateCourierAvailabilityService(winnerCourierId, {
          isAvailable: true,
          expectedVersion: winnerUser!.version,
        }),
      ).rejects.toMatchObject({ code: 'ACTIVE_TRIP' });

      // Winner cannot claim assignment2 while locked (COURIER_BUSY)
      await expect(
        claimCourierAssignmentService(
          winnerCourierId,
          assignment2Id,
          { expectedVersion: 0 },
          { correlationId: cid, idempotencyKey: 'busy-courier-claim-order2-01' },
        ),
      ).rejects.toMatchObject({ code: 'COURIER_BUSY' });

      // Room join auth passes for winner, denies stranger/loser
      const joinPass = await authorizeJoinOrderRoomService({
        socketIdentity: {
          userId: winnerCourierId,
          sessionId: 'sess_ok',
          sessionVersion: 1,
          role: 'delivery',
          tokenExpiresAtMs: Date.now() + 60_000,
        },
        rawPayload: { orderId: order1.id, assignmentId: assignment1Id },
      });
      expect(joinPass.room).toBe(`assignment:${assignment1Id}`);

      await expect(
        authorizeJoinOrderRoomService({
          socketIdentity: {
            userId: losingCourierId,
            sessionId: 'sess_no',
            sessionVersion: 1,
            role: 'delivery',
            tokenExpiresAtMs: Date.now() + 60_000,
          },
          rawPayload: { orderId: order1.id, assignmentId: assignment1Id },
        }),
      ).rejects.toMatchObject({ code: 'ROOM_ACCESS_DENIED' });

      // 5. Revoke active Assigned attempt (API-047), verify lost-response replay denied, and redispatch attempt #2
      const winnerIdemKey =
        `race01-claim-${claimResults.findIndex((r) => r.status === 'fulfilled')}-${winnerCourierId.slice(-6)}`.padEnd(
          20,
          '0',
        );
      const revoked = await revokeAdminAssignmentService(
        adminId,
        order1.id,
        {
          assignmentId: assignment1Id,
          reason: 'Reassigning before store pickup',
          expectedVersion: 1,
        },
        { correlationId: cid, idempotencyKey: 'revoke-order1-attempt1-0001' },
      );
      expect(revoked.result.order.orderStatus).toBe('ReadyForPickup');
      expect(revoked.result.assignment?.status).toBe('Cancelled');

      // Former courier active-order & room auth immediately cleared
      const formerActive = await getCourierActiveOrderService(winnerCourierId);
      expect(formerActive.order).toBeNull();
      await expect(
        authorizeJoinOrderRoomService({
          socketIdentity: {
            userId: winnerCourierId,
            sessionId: 'sess_ok',
            sessionVersion: 1,
            role: 'delivery',
            tokenExpiresAtMs: Date.now() + 60_000,
          },
          rawPayload: { orderId: order1.id, assignmentId: assignment1Id },
        }),
      ).rejects.toMatchObject({ code: 'ROOM_ACCESS_DENIED' });

      // Lost-response claim replay after revocation MUST be denied with 409 ASSIGNMENT_REVOKED
      await expect(
        claimCourierAssignmentService(
          winnerCourierId,
          assignment1Id,
          { expectedVersion: 0 },
          { correlationId: cid, idempotencyKey: winnerIdemKey },
        ),
      ).rejects.toMatchObject({ code: 'ASSIGNMENT_REVOKED' });

      // Redispatch order1 cleanly as attemptNumber 2
      const d1Attempt2 = await dispatchAdminOrderService(
        adminId,
        order1.id,
        { expectedVersion: revoked.result.order.version },
        { correlationId: cid, idempotencyKey: 'dispatch-order1-attempt2-0001' },
      );
      expect(d1Attempt2.result.assignment).toBeDefined();
      const attempt2Doc = await DeliveryAssignmentModel.findById(
        d1Attempt2.result.assignment!.id,
      ).lean();
      expect(attempt2Doc?.attemptNumber).toBe(2);

      // Admin detail & dispatch board reflect attempt history
      const adminDetail = await getAdminOrderDetailService(adminId, order1.id);
      expect(adminDetail.assignments).toHaveLength(2);
      const dispatchQueue = await listAdminDispatchService(adminId, { orderId: order1.id });
      expect(dispatchQueue.items.length).toBeGreaterThanOrEqual(1);

      // 6. Expiry worker expires due open offers
      await DeliveryAssignmentModel.updateOne(
        { _id: new Types.ObjectId(assignment2Id) },
        { $set: { expiresAt: new Date(Date.now() - 10_000) } },
      );
      const expiryReport = await expireDueDeliveryOffers({
        now: new Date(),
        correlationId: cid,
      });
      expect(expiryReport.expiredCount).toBe(1);
      const order2AfterExpiry = await OrderModel.findById(order2.id).lean();
      expect(order2AfterExpiry?.currentAssignmentId).toBeNull();

      // 7. Admin cancellation of ReadyForPickup order with Open offer clears active assignment cleanly
      const cancelled = await cancelAdminOrderService(
        adminId,
        order1.id,
        {
          reason: 'Customer cancelled before pickup',
          expectedVersion: d1Attempt2.result.order.version,
        },
        { correlationId: cid, idempotencyKey: 'cancel-order1-with-open-0001' },
      );
      expect(cancelled.result.order.orderStatus).toBe('Cancelled');
      const attempt2Cancelled = await DeliveryAssignmentModel.findById(
        d1Attempt2.result.assignment!.id,
      ).lean();
      expect(attempt2Cancelled?.status).toBe('Cancelled');
      expect(attempt2Cancelled?.isActive).toBe(false);

      // Verify helper compilation for updateOwnProfile email/phone update smoke parity
      expect(typeof updateOwnProfile).toBe('function');
    });
  },
);
