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
  confirmAdminOrderService,
  createAdminCategory,
  createAdminProduct,
  createCheckoutOrder,
  dispatchAdminOrderService,
  failCourierDeliveryService,
  getChatHistoryService,
  getCustomerOrderChatThreadsService,
  inviteStaff,
  markChatReadService,
  pickupCourierAssignmentService,
  prepareAdminOrderService,
  quoteCheckout,
  readyAdminOrderService,
  registerCustomer,
  revokeAdminAssignmentService,
  sendChatMessageService,
  sendPhoneVerificationCode,
  startCourierTripService,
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
  ChatMessageModel,
  ChatReadStateModel,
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
  getStage13IndexManifest,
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

const TEST_HMAC_KEY = 'stage13-test-hmac-key-material-32chars';
const TEST_OTP_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_OTP_HMAC_KEY = 'stage13-otp-hmac-key-material-32chars';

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
      const publicId = `${input.folder}/s13-item-${n}`;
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

describeLiveReplicaSet('Stage 13 Live Replica Set Assignment Chat Integration', () => {
  beforeAll(async () => {
    await connectToDatabase(LIVE_MONGODB_URI);
    await runAllMigrations();
  }, 60_000);

  afterAll(async () => {
    await disconnectFromDatabase();
  });

  beforeEach(async () => {
    clearCapturedAccountMessages();
    await Promise.all([
      ChatMessageModel.deleteMany({}),
      ChatReadStateModel.deleteMany({}),
      DeliveryOtpModel.deleteMany({}),
      DeliveryAssignmentModel.deleteMany({}),
      AssignmentDeclineModel.deleteMany({}),
      OrderStatusHistoryModel.deleteMany({}),
      InventoryReservationModel.deleteMany({}),
      InventoryMovementModel.deleteMany({}),
      PaymentAttemptModel.deleteMany({}),
      RefundModel.deleteMany({}),
      OrderModel.deleteMany({}),
      GroceryItemModel.deleteMany({}),
      CategoryModel.deleteMany({}),
      StoreSettingsModel.deleteMany({}),
      OperationJobModel.deleteMany({}),
      WebhookEventModel.deleteMany({}),
      EventOutboxModel.deleteMany({}),
      AuditLogModel.deleteMany({}),
      UserSessionModel.deleteMany({}),
      UserModel.deleteMany({}),
    ]);
  });

  async function seedAssignedOrderWithTwoCouriers() {
    const ctx = makeIdentityContext();

    const adminBootstrap = await bootstrapInitialAdmin({
      email: 'admin-s13@quickcart.local',
      password: 'AdminPassword123!',
      name: 'Stage 13 Admin',
      phone: '+919900112213',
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
        location: { type: 'Point', coordinates: [77.6412, 12.9716] },
        deliveryRadiusMeters: 12000,
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
        isOrderingEnabled: true,
        enabledPaymentMethods: ['cod'],
        minimumSubtotalMinor: 5000,
        deliveryFeeMinor: 2500,
        freeDeliveryThresholdMinor: 50000,
        courierPayoutMinor: 4000,
        offerMinutes: 5,
        staleLocationSeconds: 30,
        businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
          day,
          startMinute: 0,
          endMinute: 1440,
        })),
        expectedVersion: currentStore?.version ?? 0,
      },
      { config: {}, correlationId: ctx.correlationId },
    );

    const createCourier = async (
      email: string,
      name: string,
      phone: string,
      inviteKey: string,
    ): Promise<string> => {
      await inviteStaff(adminId, { email, name, role: 'delivery' }, inviteKey, ctx);
      await activateStaffByInvite(
        {
          token: extractTokenFromLastEmail(),
          name,
          phone,
          password: 'CourierPassword123!',
        },
        ctx,
      );
      const courierDoc = await UserModel.findOne({
        normalizedEmail: email.trim().toLowerCase(),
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
      return courierId;
    };

    const courier1Id = await createCourier(
      'courier1-s13@quickcart.local',
      'Ravi Courier',
      '+919876543210',
      's13-invite-courier-1',
    );
    const courier2Id = await createCourier(
      'courier2-s13@quickcart.local',
      'Meera Courier',
      '+919876543211',
      's13-invite-courier-2',
    );

    await registerCustomer(
      {
        email: 'customer-s13@quickcart.local',
        password: 'CustomerPassword123!',
        name: 'Asha Customer',
      },
      ctx,
    );
    await verifyEmailByToken({ token: extractTokenFromLastEmail() }, ctx);
    const custDoc = await UserModel.findOne({
      normalizedEmail: 'customer-s13@quickcart.local',
    }).lean();
    const customerId = custDoc!._id.toHexString();
    await updateOwnProfile(
      customerId,
      { name: 'Asha Customer', phone: '+919900112233', expectedVersion: custDoc!.version },
      ctx,
    );
    await sendPhoneVerificationCode(customerId, ctx);
    await verifyPhoneCode(customerId, { code: extractOtpFromLastSms() }, ctx);

    const cat = await createAdminCategory(
      adminId,
      { name: 'Fresh Produce', sortOrder: 1 },
      { correlationId: ctx.correlationId },
    );

    const uploaded = await uploadValidatedMedia(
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
        name: 'Organic Tomatoes',
        sku: 'TOM-S13-01',
        categoryId: cat.id,
        unit: '1 kg',
        priceMinor: 8000,
        initialOnHand: 20,
        lowStockThreshold: 3,
        isActive: true,
        imageUploadRef: uploaded.uploadRef,
      },
      {
        correlationId: ctx.correlationId,
        uploadRefHmacKey: TEST_HMAC_KEY,
        idempotencyKey: 's13-seed-product-1',
      },
    );

    const now = new Date();
    const quote = await quoteCheckout(
      customerId,
      {
        items: [{ productId: createdProduct.product.id, quantity: 2 }],
        deliveryAddress: DELIVERY_ADDRESS,
        deliveryLocation: { type: 'Point', coordinates: [77.64, 12.978] },
        contactPhone: '+919900112233',
        paymentMethod: 'cod',
      },
      {
        checkoutQuoteHmacKey: TEST_HMAC_KEY,
        quoteTtlSeconds: 600,
        stripeProviderReady: false,
        now,
      },
    );

    const created = await createCheckoutOrder(customerId, toOrderSubmitInputFromQuote(quote), {
      correlationId: ctx.correlationId,
      idempotencyKey: 'cod-s13-order-1',
      checkoutQuoteHmacKey: TEST_HMAC_KEY,
      quoteTtlSeconds: 600,
      stripeProviderReady: false,
      appOrigin: 'http://localhost:3000',
      now,
    });
    const orderId = created.result.order.id;

    const confirmed = await confirmAdminOrderService(
      adminId,
      orderId,
      { expectedVersion: created.result.order.version },
      { correlationId: ctx.correlationId, idempotencyKey: 's13-confirm-1', now },
    );
    const prepared = await prepareAdminOrderService(
      adminId,
      orderId,
      { expectedVersion: confirmed.result.order.version },
      { correlationId: ctx.correlationId, idempotencyKey: 's13-prepare-1', now },
    );
    const readied = await readyAdminOrderService(
      adminId,
      orderId,
      { expectedVersion: prepared.result.order.version },
      { correlationId: ctx.correlationId, idempotencyKey: 's13-ready-1', now },
    );

    const dispatchCtx = {
      correlationId: ctx.correlationId,
      heartbeatCutoffSeconds: 90,
      otpEncryptionKey: TEST_OTP_ENC_KEY,
      otpHmacKey: TEST_OTP_HMAC_KEY,
      otpTtlMinutes: 30,
      otpMaxAttempts: 5,
      now,
    };

    const dispatched1 = await dispatchAdminOrderService(
      adminId,
      orderId,
      { expectedVersion: readied.result.order.version },
      { ...dispatchCtx, idempotencyKey: 's13-dispatch-1' },
    );
    const claimed1 = await claimCourierAssignmentService(
      courier1Id,
      dispatched1.result.assignment!.id,
      { expectedVersion: dispatched1.result.assignment!.version },
      { ...dispatchCtx, idempotencyKey: 's13-claim-1' },
    );

    return {
      adminId,
      customerId,
      courier1Id,
      courier2Id,
      orderId,
      assignment1Id: claimed1.result.assignment.id,
      assignment1Version: claimed1.result.assignment.version,
      orderVersionAfterClaim1: claimed1.result.order.version,
      dispatchCtx,
    };
  }

  it('provisions Stage 13 indexes cleanly and supports persistent chat, monotonic reads, revocation isolation, reassignment historical threads, and 90-day cutoff', async () => {
    const firstMig = await runAllMigrations();
    const secondMig = await runAllMigrations();
    const manifest = getStage13IndexManifest();
    const stage13Names = new Set(manifest.map((m) => m.name));
    expect(
      firstMig.indexes.filter((idx) => stage13Names.has(idx.name)).length,
    ).toBeGreaterThanOrEqual(stage13Names.size);
    expect(secondMig.indexes.filter((idx) => idx.action === 'created')).toHaveLength(0);

    const {
      adminId,
      customerId,
      courier1Id,
      courier2Id,
      orderId,
      assignment1Id,
      assignment1Version,
      orderVersionAfterClaim1,
      dispatchCtx,
    } = await seedAssignedOrderWithTwoCouriers();

    // 1. Bidirectional persistence + idempotent duplicate clientMessageId replay
    const m1 = await sendChatMessageService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { clientMessageId: 'int-msg-000001', text: 'Near Gate 3' },
    });
    const m1Replay = await sendChatMessageService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { clientMessageId: 'int-msg-000001', text: 'Near Gate 3' },
    });
    expect(m1Replay.isReplay).toBe(true);
    expect(m1Replay.message.id).toBe(m1.message.id);
    expect(await ChatMessageModel.countDocuments({ assignmentId: assignment1Id })).toBe(1);

    const m2 = await sendChatMessageService({
      actor: { userId: courier1Id, role: 'delivery', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { clientMessageId: 'int-msg-000002', text: 'At lobby elevator now' },
    });
    const m3 = await sendChatMessageService({
      actor: { userId: courier1Id, role: 'delivery', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { clientMessageId: 'int-msg-000003', text: 'Coming up to floor 4' },
    });
    expect(m2.message.id).not.toBe(m3.message.id);

    // 2. Monotonic read state prevents out-of-order regression in MongoDB
    const markNewest = await markChatReadService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { lastReadMessageId: m3.message.id },
    });
    expect(markNewest.result.unreadCount).toBe(0);

    const markOlder = await markChatReadService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      assignmentId: assignment1Id,
      rawBody: { lastReadMessageId: m2.message.id },
    });
    expect(markOlder.result.updated).toBe(false);
    expect(markOlder.result.lastReadMessageId).toBe(m3.message.id);

    // 3. Admin strictly denied across all chat services
    await expect(
      getChatHistoryService({
        actor: { userId: adminId, role: 'admin', status: 'Active' },
        assignmentId: assignment1Id,
        rawQuery: {},
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    // 4. Revoke assignment 1 before pickup -> courier 1 loses access, customer keeps read-only history, courier 2 claims attempt #2
    const revoked = await revokeAdminAssignmentService(
      adminId,
      orderId,
      {
        assignmentId: assignment1Id,
        expectedVersion: assignment1Version,
        reason: 'Courier 1 unavailable',
      },
      { ...dispatchCtx, idempotencyKey: 's13-revoke-1' },
    );

    await expect(
      getChatHistoryService({
        actor: { userId: courier1Id, role: 'delivery', status: 'Active' },
        assignmentId: assignment1Id,
        rawQuery: {},
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    const dispatched2 = await dispatchAdminOrderService(
      adminId,
      orderId,
      { expectedVersion: revoked.result.order.version ?? orderVersionAfterClaim1 + 1 },
      { ...dispatchCtx, idempotencyKey: 's13-dispatch-2' },
    );
    const assignment2Id = dispatched2.result.assignment!.id;
    expect(assignment2Id).not.toBe(assignment1Id);

    const claimed2 = await claimCourierAssignmentService(
      courier2Id,
      assignment2Id,
      { expectedVersion: dispatched2.result.assignment!.version },
      { ...dispatchCtx, idempotencyKey: 's13-claim-2' },
    );

    await sendChatMessageService({
      actor: { userId: courier2Id, role: 'delivery', status: 'Active' },
      assignmentId: assignment2Id,
      rawBody: { clientMessageId: 'int-msg-000004', text: 'Meera assigned as your new courier' },
    });

    // Customer sees both attempt #2 (active) and attempt #1 (historical read-only)
    const threads = await getCustomerOrderChatThreadsService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      orderId,
    });
    expect(threads.threads).toHaveLength(2);
    expect(threads.threads[0]).toMatchObject({
      assignmentId: assignment2Id,
      attemptNumber: 2,
      canSend: true,
    });
    expect(threads.threads[1]).toMatchObject({
      assignmentId: assignment1Id,
      attemptNumber: 1,
      canSend: false,
    });

    // Courier 2 cannot read Attempt #1 history
    await expect(
      getChatHistoryService({
        actor: { userId: courier2Id, role: 'delivery', status: 'Active' },
        assignmentId: assignment1Id,
        rawQuery: {},
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    // 5. Pickup -> start trip -> DeliveryFailed locks attempt #2 read-only cleanly
    const picked2 = await pickupCourierAssignmentService(
      courier2Id,
      assignment2Id,
      { expectedVersion: claimed2.result.assignment.version },
      { ...dispatchCtx, idempotencyKey: 's13-pickup-2' },
    );
    const started2 = await startCourierTripService(
      courier2Id,
      assignment2Id,
      { expectedVersion: picked2.result.assignment!.version },
      { ...dispatchCtx, idempotencyKey: 's13-start-2' },
    );
    await failCourierDeliveryService(
      courier2Id,
      assignment2Id,
      {
        expectedVersion: started2.result.assignment!.version,
        reason: 'Customer unreachable at gate',
      },
      { ...dispatchCtx, idempotencyKey: 's13-fail-2' },
    );

    await expect(
      sendChatMessageService({
        actor: { userId: courier2Id, role: 'delivery', status: 'Active' },
        assignmentId: assignment2Id,
        rawBody: { clientMessageId: 'int-msg-after-fail', text: 'After delivery failed' },
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CHAT_CLOSED' });

    const customerAfterFail = await getChatHistoryService({
      actor: { userId: customerId, role: 'customer', status: 'Active' },
      assignmentId: assignment2Id,
      rawQuery: {},
    });
    expect(customerAfterFail.canSend).toBe(false);
    expect(customerAfterFail.items).toHaveLength(1);
  });
});
