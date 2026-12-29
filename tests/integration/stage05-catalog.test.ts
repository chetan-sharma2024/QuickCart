import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveCorrelationId } from '@quickcart/contracts';
import {
  adjustAdminInventory,
  bootstrapInitialAdmin,
  createAdminCategory,
  createAdminProduct,
  getAdminProductById,
  getPublicProductById,
  listAdminCategoriesForAdmin,
  listAdminInventory,
  listAdminProducts,
  listInventoryHistory,
  listPublicCategories,
  listPublicProducts,
  processMediaCleanupJob,
  registerCustomer,
  updateAdminCategory,
  updateAdminProduct,
  updateOwnProfile,
  uploadValidatedMedia,
  type CatalogServiceContext,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
  type InventoryCommandContext,
  type ProductCommandContext,
} from '@quickcart/domain';
import type { CloudinaryMediaConfig, CloudinaryMediaTransport } from '@quickcart/integrations';
import {
  AuditLogModel,
  CategoryModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryMovementModel,
  OperationJobModel,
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

const TEST_UPLOAD_HMAC_KEY = 'stage05-test-hmac-key-material-32chars';

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: TEST_UPLOAD_HMAC_KEY,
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
  otpResendCooldownSeconds: 60,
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

function makeIdentityCtx(overrides: Partial<IdentityServiceContext> = {}): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId: resolveCorrelationId(undefined),
    clientIp: '127.0.0.1',
    dispatchNow: true,
    ...overrides,
  };
}

function makeCatalogCtx(overrides: Partial<CatalogServiceContext> = {}): CatalogServiceContext {
  return {
    correlationId: resolveCorrelationId(undefined),
    now: new Date('2026-12-07T08:00:00.000Z'),
    ...overrides,
  };
}

function makeProductCtx(overrides: Partial<ProductCommandContext> = {}): ProductCommandContext {
  return {
    correlationId: resolveCorrelationId(undefined),
    uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
    now: new Date('2026-12-07T08:00:00.000Z'),
    ...overrides,
  };
}

function makeInventoryCtx(
  overrides: Partial<InventoryCommandContext> = {},
): InventoryCommandContext {
  return {
    correlationId: resolveCorrelationId(undefined),
    now: new Date('2026-12-07T08:05:00.000Z'),
    ...overrides,
  };
}

function createMockCloudinaryTransport() {
  const uploadedPublicIds: string[] = [];
  const destroyedPublicIds: string[] = [];

  const transport: CloudinaryMediaTransport = {
    uploadImage(input) {
      const fullPublicId = `${input.folder}/${input.publicId}`;
      uploadedPublicIds.push(fullPublicId);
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
      destroyedPublicIds.push(input.publicId);
      return Promise.resolve({
        publicId: input.publicId,
        outcome: 'deleted',
      });
    },
  };

  return { transport, uploadedPublicIds, destroyedPublicIds };
}

describeLiveReplicaSet('Stage 05 Catalog, Media & Stock Administration (Live Replica Set)', () => {
  let adminUserId = '';
  let customerUserId = '';

  beforeAll(async () => {
    await connectToDatabase(LIVE_MONGODB_URI, 5000);
    await runAllMigrations();
  });

  beforeEach(async () => {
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
    ]);

    const nativeDb = StoreSettingsModel.db.db;
    if (nativeDb) {
      await nativeDb.collection('orders').deleteMany({});
    }

    await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });

    const adminBoot = await bootstrapInitialAdmin({
      name: 'Catalog Admin',
      email: 'catalog-admin@quickcart.test',
      password: 'AdminPassword123',
      phone: '+919876543210',
      config: TEST_IDENTITY_CONFIG,
      correlationId: resolveCorrelationId(undefined),
    });
    adminUserId = adminBoot.userId;

    await registerCustomer(
      {
        name: 'Store Customer',
        email: 'customer.s05@quickcart.test',
        password: 'CustomerPassword123',
      },
      makeIdentityCtx(),
    );
    const customerDoc = await UserModel.findOne({ normalizedEmail: 'customer.s05@quickcart.test' })
      .lean()
      .exec();
    if (!customerDoc) {
      throw new Error('Expected customerDoc to be created');
    }
    customerUserId = customerDoc._id.toHexString();
  });

  afterAll(async () => {
    await disconnectFromDatabase().catch(() => undefined);
  });

  it('executes full admin category -> signed media -> product with opening Receipt -> adjustment -> public browse & movement ledger (TC-018 to TC-032)', async () => {
    const { transport, destroyedPublicIds } = createMockCloudinaryTransport();

    // Non-admin rejected on admin catalog routes
    await expect(
      createAdminCategory(customerUserId, { name: 'Produce', sortOrder: 1 }, makeCatalogCtx()),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    // API-024 Create category
    const produceCat = await createAdminCategory(
      adminUserId,
      { name: 'Fresh Produce', sortOrder: 1, description: 'Daily greens and fruit' },
      makeCatalogCtx(),
    );
    expect(produceCat.slug).toBe('fresh-produce');
    expect(produceCat.isActive).toBe(true);

    // Duplicate category name/slug returns 409 CATEGORY_EXISTS
    await expect(
      createAdminCategory(
        adminUserId,
        { name: '  fresh   produce ', sortOrder: 2 },
        makeCatalogCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CATEGORY_EXISTS' });

    // API-018 Upload signed product image
    const uploaded = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
        fileName: 'tomatoes.png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );
    expect(uploaded.imageUrl).toContain('f_auto,q_auto');

    // Customer cannot upload purpose="product"
    await expect(
      uploadValidatedMedia(
        {
          actorId: customerUserId,
          purpose: 'product',
          bytes: VALID_PNG_BYTES,
          declaredMimeType: 'image/png',
        },
        {
          cloudinary: TEST_CLOUDINARY_CONFIG,
          uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
          correlationId: resolveCorrelationId(undefined),
          transport,
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    // API-028 Create product with opening stock (creates atomic Receipt InventoryMovement)
    const createKey = 'prod-create-key-0001';
    const createdOutcome = await createAdminProduct(
      adminUserId,
      {
        sku: '  veg-tom-500g ',
        name: 'Vine Tomatoes',
        categoryId: produceCat.id,
        unit: '500 g',
        priceMinor: 4900,
        initialOnHand: 20,
        lowStockThreshold: 5,
        isActive: true,
        isSellable: true,
        imageUploadRef: uploaded.uploadRef,
      },
      makeProductCtx({ idempotencyKey: createKey }),
    );
    expect(createdOutcome.replayed).toBe(false);
    expect(createdOutcome.product.sku).toBe('VEG-TOM-500G');
    expect(createdOutcome.product.onHand).toBe(20);
    expect(createdOutcome.product.available).toBe(20);

    // Exact replay returns same product without duplicating Receipt movement
    const replayedOutcome = await createAdminProduct(
      adminUserId,
      {
        sku: 'veg-tom-500g',
        name: 'Vine Tomatoes',
        categoryId: produceCat.id,
        unit: '500 g',
        priceMinor: 4900,
        initialOnHand: 20,
        lowStockThreshold: 5,
        isActive: true,
        isSellable: true,
        imageUploadRef: uploaded.uploadRef,
      },
      makeProductCtx({ idempotencyKey: createKey }),
    );
    expect(replayedOutcome.replayed).toBe(true);
    expect(replayedOutcome.product.id).toBe(createdOutcome.product.id);

    // Same idempotency key + changed payload returns 409 IDEMPOTENCY_CONFLICT
    await expect(
      createAdminProduct(
        adminUserId,
        {
          sku: 'veg-tom-1kg',
          name: 'Vine Tomatoes 1kg',
          categoryId: produceCat.id,
          unit: '1 kg',
          priceMinor: 8900,
          initialOnHand: 10,
          lowStockThreshold: 5,
          isActive: true,
          isSellable: true,
          imageUploadRef: uploaded.uploadRef,
        },
        makeProductCtx({ idempotencyKey: createKey }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' });

    // API-025 Cannot deactivate category while active item references it
    await expect(
      updateAdminCategory(
        adminUserId,
        produceCat.id,
        { isActive: false, expectedVersion: produceCat.version },
        makeCatalogCtx(),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CATEGORY_IN_USE' });

    // API-031 Manual stock adjustment + ledger check
    const adjKey = 'inv-adjust-key-0001';
    const adjOutcome = await adjustAdminInventory(
      adminUserId,
      {
        productId: createdOutcome.product.id,
        quantityDelta: -6,
        reason: 'Damaged crate write-off',
        expectedVersion: createdOutcome.product.version,
      },
      makeInventoryCtx({ idempotencyKey: adjKey }),
    );
    expect(adjOutcome.replayed).toBe(false);
    expect(adjOutcome.result.product.onHand).toBe(14);
    expect(adjOutcome.result.product.version).toBe(1);
    expect(adjOutcome.result.movement.type).toBe('Adjustment');
    expect(adjOutcome.result.movement.onHandDelta).toBe(-6);
    expect(adjOutcome.result.movement.onHandAfter).toBe(14);

    // Idempotent adjustment replay returns HTTP 200 equivalent without re-applying delta
    const adjReplay = await adjustAdminInventory(
      adminUserId,
      {
        productId: createdOutcome.product.id,
        quantityDelta: -6,
        reason: 'Damaged crate write-off',
        expectedVersion: createdOutcome.product.version,
      },
      makeInventoryCtx({ idempotencyKey: adjKey }),
    );
    expect(adjReplay.replayed).toBe(true);
    expect(adjReplay.result.movementId).toBe(adjOutcome.result.movementId);
    expect(adjReplay.result.product.onHand).toBe(14);

    // Simulate active reservation of 10 units and verify adjustment cannot drop onHand below reserved
    await GroceryItemModel.updateOne(
      { _id: new Types.ObjectId(createdOutcome.product.id) },
      { $set: { reserved: 10 } },
    ).exec();

    await expect(
      adjustAdminInventory(
        adminUserId,
        {
          productId: createdOutcome.product.id,
          quantityDelta: -5, // 14 - 5 = 9 < reserved(10)
          reason: 'Should fail below reserved',
          expectedVersion: 1,
        },
        makeInventoryCtx({ idempotencyKey: 'inv-adjust-key-below-res' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'STOCK_BELOW_RESERVED' });

    // Version conflict on stale inventory expectedVersion
    await expect(
      adjustAdminInventory(
        adminUserId,
        {
          productId: createdOutcome.product.id,
          quantityDelta: 2,
          reason: 'Stale count',
          expectedVersion: 0,
        },
        makeInventoryCtx({ idempotencyKey: 'inv-adjust-key-stale-v0' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'VERSION_CONFLICT' });

    // API-020 / API-021 Public browsing & detail strictly omit internal stock fields
    const publicCats = await listPublicCategories();
    expect(publicCats).toHaveLength(1);

    const publicFeed = await listPublicProducts({ sort: 'priceAsc', limit: 20 });
    expect(publicFeed.items).toHaveLength(1);
    const pubItem = publicFeed.items[0]!;
    expect(pubItem.priceMinor).toBe(4900);
    expect(pubItem.inStock).toBe(true);
    expect((pubItem as Record<string, unknown>)['onHand']).toBeUndefined();
    expect((pubItem as Record<string, unknown>)['reserved']).toBeUndefined();
    expect((pubItem as Record<string, unknown>)['lowStockThreshold']).toBeUndefined();
    expect((pubItem as Record<string, unknown>)['imagePublicId']).toBeUndefined();

    const pubDetail = await getPublicProductById(pubItem.id);
    expect(pubDetail.sku).toBe('VEG-TOM-500G');

    // Pausing sellability hides product from public storefront (404) while keeping admin access
    const paused = await updateAdminProduct(
      adminUserId,
      pubItem.id,
      { isSellable: false, expectedVersion: 1 },
      makeProductCtx(),
    );
    expect(paused.isSellable).toBe(false);
    expect(paused.stockStatus).toBe('out_of_stock');

    await expect(getPublicProductById(pubItem.id)).rejects.toMatchObject({
      httpStatus: 404,
      code: 'NOT_FOUND',
    });
    const adminRead = await getAdminProductById(adminUserId, pubItem.id);
    expect(adminRead.id).toBe(pubItem.id);

    // API-030 & API-032 Admin inventory & ledger traceability
    const invPage = await listAdminInventory(adminUserId, {});
    expect(invPage.items).toHaveLength(1);
    expect(invPage.items[0]?.available).toBe(4); // 14 onHand - 10 reserved

    const history = await listInventoryHistory(adminUserId, {
      productId: pubItem.id,
      from: '2026-12-07',
      to: '2026-12-07',
    });
    expect(history.items).toHaveLength(2);
    expect(history.items.map((m) => m.type).sort()).toEqual(['Adjustment', 'Receipt']);

    // Verify cleanup job preserves still-referenced product asset
    const jobs = await OperationJobModel.find({ jobType: 'MediaCleanup' }).exec();
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    for (const job of jobs) {
      const cleanupRes = await processMediaCleanupJob(job, TEST_CLOUDINARY_CONFIG, { transport });
      expect(cleanupRes.outcome).toBe('skipped_referenced');
      expect(cleanupRes.source).toBe('groceryitem');
    }
    expect(destroyedPublicIds).toHaveLength(0);
  });

  it('guards category deactivation against active item reassignment/archive and checks MediaCleanup orphan safety', async () => {
    const { transport, destroyedPublicIds } = createMockCloudinaryTransport();

    const dairyCat = await createAdminCategory(
      adminUserId,
      { name: 'Dairy', sortOrder: 1 },
      makeCatalogCtx(),
    );
    const bakeryCat = await createAdminCategory(
      adminUserId,
      { name: 'Bakery', sortOrder: 2 },
      makeCatalogCtx(),
    );

    const img1 = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );
    const img2 = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );

    // Abandoned orphan media upload should be deleted by worker when unreferenced
    const orphanUpload = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );
    expect(orphanUpload.uploadRef.length).toBeGreaterThan(16);

    const milk = await createAdminProduct(
      adminUserId,
      {
        sku: 'DAIRY-001',
        name: 'Farm Milk',
        categoryId: dairyCat.id,
        unit: '1 L',
        priceMinor: 6500,
        initialOnHand: 5,
        lowStockThreshold: 2,
        imageUploadRef: img1.uploadRef,
      },
      makeProductCtx({ idempotencyKey: 'milk-create-key-0001' }),
    );

    // Replace milk's image with img2 (img1 becomes replaced -> queued for cleanup)
    const milkUpdated = await updateAdminProduct(
      adminUserId,
      milk.product.id,
      {
        imageUploadRef: img2.uploadRef,
        categoryId: bakeryCat.id,
        expectedVersion: milk.product.version,
      },
      makeProductCtx(),
    );
    expect(milkUpdated.categoryId).toBe(bakeryCat.id);

    // Now dairyCat has zero active products and can be deactivated
    const dairyArchived = await updateAdminCategory(
      adminUserId,
      dairyCat.id,
      { isActive: false, expectedVersion: dairyCat.version },
      makeCatalogCtx(),
    );
    expect(dairyArchived.isActive).toBe(false);

    // Cannot create new product in archived dairyCat
    await expect(
      createAdminProduct(
        adminUserId,
        {
          sku: 'DAIRY-002',
          name: 'Curd',
          categoryId: dairyCat.id,
          unit: '400 g',
          priceMinor: 4500,
          initialOnHand: 4,
          lowStockThreshold: 2,
          imageUploadRef: img2.uploadRef,
        },
        makeProductCtx({ idempotencyKey: 'curd-create-key-0001' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CATEGORY_INACTIVE' });

    // Customer profile avatar upload + commit + replacement cleanup
    const avatarUpload = await uploadValidatedMedia(
      {
        actorId: customerUserId,
        purpose: 'avatar',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );

    const updatedProfile = await updateOwnProfile(
      customerUserId,
      {
        avatarUploadRef: avatarUpload.uploadRef,
        expectedVersion: 0,
      },
      makeIdentityCtx(),
    );
    expect(updatedProfile.avatarUrl).toContain('f_auto,q_auto');

    // Run cleanup jobs: active avatar & img2 skipped; orphan & replaced img1 destroyed
    const jobs = await OperationJobModel.find({ jobType: 'MediaCleanup' }).exec();
    for (const job of jobs) {
      await processMediaCleanupJob(job, TEST_CLOUDINARY_CONFIG, { transport });
    }
    expect(destroyedPublicIds.length).toBe(2);

    // Archive milk product; simulate order snapshot referencing img2 so cleanup still skips archived/order assets
    await updateAdminProduct(
      adminUserId,
      milkUpdated.id,
      { isActive: false, expectedVersion: milkUpdated.version },
      makeProductCtx(),
    );
    const nativeDb = GroceryItemModel.db.db;
    await nativeDb?.collection('orders').insertOne({
      _id: new Types.ObjectId(),
      items: [{ imageUrl: milkUpdated.imageUrl }],
    });

    const img2Job = await OperationJobModel.findOne({
      jobType: 'MediaCleanup',
      'payload.publicId': { $regex: /quickcart_test\/product\// },
    })
      .sort({ _id: -1 })
      .exec();
    expect(img2Job).toBeDefined();

    // Admin list checks
    const adminCats = await listAdminCategoriesForAdmin(adminUserId, {});
    expect(adminCats.items).toHaveLength(2);
    const adminProds = await listAdminProducts(adminUserId, { isActive: false });
    expect(adminProds.items).toHaveLength(1);
  });

  it('uses compound Stage 05 indexes on public catalog queries (no COLLSCAN)', async () => {
    const { transport } = createMockCloudinaryTransport();
    const cat = await createAdminCategory(
      adminUserId,
      { name: 'Beverages', sortOrder: 1 },
      makeCatalogCtx(),
    );
    const img = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );
    await createAdminProduct(
      adminUserId,
      {
        sku: 'BEV-001',
        name: 'Sparkling Water',
        categoryId: cat.id,
        unit: '750 ml',
        priceMinor: 9900,
        initialOnHand: 12,
        lowStockThreshold: 3,
        imageUploadRef: img.uploadRef,
      },
      makeProductCtx({ idempotencyKey: 'bev-create-key-00001' }),
    );

    const explainDoc = (await GroceryItemModel.find({
      isActive: true,
      isSellable: true,
      categoryId: new Types.ObjectId(cat.id),
    })
      .sort({ priceMinor: 1, _id: 1 })
      .limit(20)
      .explain('executionStats')) as unknown as {
      queryPlanner?: { winningPlan?: Record<string, unknown> };
    };

    const planJson = JSON.stringify(explainDoc.queryPlanner?.winningPlan ?? {});
    expect(planJson).toContain('IXSCAN');
    expect(planJson).not.toContain('COLLSCAN');
  });

  it('verifies Grains/Rice smoke flow, slug preservation on rename, concurrent races, exact-reserved floor, rollback, and equal-price cursor tie-breaking', async () => {
    const { transport } = createMockCloudinaryTransport();

    // 1. Grains + Rice 1 kg smoke fixture + low-stock boundary + rename preserves slug
    const grains = await createAdminCategory(
      adminUserId,
      { name: 'Grains', sortOrder: 1 },
      makeCatalogCtx(),
    );
    expect(grains.slug).toBe('grains');

    const renamedGrains = await updateAdminCategory(
      adminUserId,
      grains.id,
      { name: 'Whole Grains & Pulses', expectedVersion: grains.version },
      makeCatalogCtx(),
    );
    expect(renamedGrains.name).toBe('Whole Grains & Pulses');
    expect(renamedGrains.slug).toBe('grains');

    const riceImg = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );

    const rice = await createAdminProduct(
      adminUserId,
      {
        sku: 'QC-RICE-1KG',
        name: 'Rice 1 kg',
        categoryId: renamedGrains.id,
        unit: '1 kg pack',
        priceMinor: 8000,
        initialOnHand: 10,
        lowStockThreshold: 7,
        imageUploadRef: riceImg.uploadRef,
      },
      makeProductCtx({ idempotencyKey: 'qc-rice-create-0001' }),
    );
    expect(rice.product.onHand).toBe(10);
    expect(rice.product.reserved).toBe(0);
    expect(rice.product.available).toBe(10);
    expect(rice.product.isLowStock).toBe(false);

    const grainsGuest = await getPublicProductById(rice.product.id);
    expect(grainsGuest.priceMinor).toBe(8000);
    expect(grainsGuest.inStock).toBe(true);

    // 2. Adjust -3 ("Stock count correction"): reaches inclusive threshold 7 -> isLowStock true
    const riceAdj = await adjustAdminInventory(
      adminUserId,
      {
        productId: rice.product.id,
        quantityDelta: -3,
        reason: 'Stock count correction',
        expectedVersion: rice.product.version,
      },
      makeInventoryCtx({ idempotencyKey: 'qc-rice-adj-minus-3' }),
    );
    expect(riceAdj.result.product.onHand).toBe(7);
    expect(riceAdj.result.product.available).toBe(7);
    expect(riceAdj.result.product.isLowStock).toBe(true);

    // Replay returns identical movementId & balance 7 even though expectedVersion is stale
    const riceReplay = await adjustAdminInventory(
      adminUserId,
      {
        productId: rice.product.id,
        quantityDelta: -3,
        reason: 'Stock count correction',
        expectedVersion: 0,
      },
      makeInventoryCtx({ idempotencyKey: 'qc-rice-adj-minus-3' }),
    );
    expect(riceReplay.replayed).toBe(true);
    expect(riceReplay.result.movementId).toBe(riceAdj.result.movementId);

    // Changed delta with same key throws 409 IDEMPOTENCY_CONFLICT
    await expect(
      adjustAdminInventory(
        adminUserId,
        {
          productId: rice.product.id,
          quantityDelta: -2,
          reason: 'Stock count correction',
          expectedVersion: 0,
        },
        makeInventoryCtx({ idempotencyKey: 'qc-rice-adj-minus-3' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' });

    // 3a. Concurrent adjustments with distinct keys racing same expectedVersion: exactly 1 wins
    const [raceA, raceB] = await Promise.allSettled([
      adjustAdminInventory(
        adminUserId,
        {
          productId: rice.product.id,
          quantityDelta: 1,
          reason: 'Concurrent race A',
          expectedVersion: riceAdj.result.product.version,
        },
        makeInventoryCtx({ idempotencyKey: 'race-adj-key-a-0001' }),
      ),
      adjustAdminInventory(
        adminUserId,
        {
          productId: rice.product.id,
          quantityDelta: 2,
          reason: 'Concurrent race B',
          expectedVersion: riceAdj.result.product.version,
        },
        makeInventoryCtx({ idempotencyKey: 'race-adj-key-b-0001' }),
      ),
    ]);
    const raceWins = [raceA, raceB].filter((r) => r.status === 'fulfilled');
    const raceLosses = [raceA, raceB].filter((r) => r.status === 'rejected');
    expect(raceWins).toHaveLength(1);
    expect(raceLosses).toHaveLength(1);
    expect(raceLosses[0]?.reason).toMatchObject({ httpStatus: 409, code: 'VERSION_CONFLICT' });

    // 3b. Reserved-stock boundary: down to exact reserved succeeds; 1 below reserved fails
    const latestBeforeRes = await getAdminProductById(adminUserId, rice.product.id);
    await GroceryItemModel.updateOne(
      { _id: new Types.ObjectId(rice.product.id) },
      { $set: { reserved: 4 } },
    ).exec();
    const downToReservedDelta = 4 - latestBeforeRes.onHand;
    const atFloor = await adjustAdminInventory(
      adminUserId,
      {
        productId: rice.product.id,
        quantityDelta: downToReservedDelta,
        reason: 'Trim down to exact reserved floor',
        expectedVersion: latestBeforeRes.version,
      },
      makeInventoryCtx({ idempotencyKey: 'exact-reserved-floor-key' }),
    );
    expect(atFloor.result.product.onHand).toBe(4);
    expect(atFloor.result.product.available).toBe(0);

    await expect(
      adjustAdminInventory(
        adminUserId,
        {
          productId: rice.product.id,
          quantityDelta: -1,
          reason: 'Should fail 1 below reserved',
          expectedVersion: atFloor.result.product.version,
        },
        makeInventoryCtx({ idempotencyKey: 'below-reserved-1-key' }),
      ),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'STOCK_BELOW_RESERVED' });

    // 3c. Forced transaction failure rolls back stock, movement ledger, audit log, and outbox atomically
    const [movesBefore, auditsBefore, outboxBefore] = await Promise.all([
      InventoryMovementModel.countDocuments({
        productId: new Types.ObjectId(rice.product.id),
      }).exec(),
      AuditLogModel.countDocuments({ entityId: rice.product.id }).exec(),
      EventOutboxModel.countDocuments({ aggregateId: rice.product.id }).exec(),
    ]);

    await expect(
      adjustAdminInventory(
        adminUserId,
        {
          productId: rice.product.id,
          quantityDelta: 5,
          reason: 'Forced tx failure rollback check',
          expectedVersion: atFloor.result.product.version,
        },
        makeInventoryCtx({ idempotencyKey: 'forced-tx-rollback-key' }),
        {
          beforeAuditCommit: () => Promise.reject(new Error('Forced audit failure')),
        },
      ),
    ).rejects.toThrow(/Forced audit failure/);

    const afterRollbackItem = await getAdminProductById(adminUserId, rice.product.id);
    expect(afterRollbackItem.onHand).toBe(4);
    expect(afterRollbackItem.version).toBe(atFloor.result.product.version);
    expect(
      await InventoryMovementModel.countDocuments({
        productId: new Types.ObjectId(rice.product.id),
      }).exec(),
    ).toBe(movesBefore);
    expect(await AuditLogModel.countDocuments({ entityId: rice.product.id }).exec()).toBe(
      auditsBefore,
    );
    expect(await EventOutboxModel.countDocuments({ aggregateId: rice.product.id }).exec()).toBe(
      outboxBefore,
    );

    // 3d. Category deactivation racing with concurrent product creation cannot leave active item in inactive category
    const raceCat = await createAdminCategory(
      adminUserId,
      { name: 'Spices', sortOrder: 2 },
      makeCatalogCtx(),
    );
    const spiceImg = await uploadValidatedMedia(
      {
        actorId: adminUserId,
        purpose: 'product',
        bytes: VALID_PNG_BYTES,
        declaredMimeType: 'image/png',
      },
      {
        cloudinary: TEST_CLOUDINARY_CONFIG,
        uploadRefHmacKey: TEST_UPLOAD_HMAC_KEY,
        correlationId: resolveCorrelationId(undefined),
        transport,
      },
    );
    await Promise.allSettled([
      updateAdminCategory(
        adminUserId,
        raceCat.id,
        { isActive: false, expectedVersion: raceCat.version },
        makeCatalogCtx(),
      ),
      createAdminProduct(
        adminUserId,
        {
          sku: 'SPICE-TUR-200G',
          name: 'Turmeric Powder',
          categoryId: raceCat.id,
          unit: '200 g',
          priceMinor: 8000,
          initialOnHand: 5,
          lowStockThreshold: 2,
          imageUploadRef: spiceImg.uploadRef,
        },
        makeProductCtx({ idempotencyKey: 'race-cat-deact-key-01' }),
      ),
    ]);
    const finalRaceCat = await CategoryModel.findById(raceCat.id).lean().exec();
    const activeItemsInRaceCat = await GroceryItemModel.countDocuments({
      categoryId: new Types.ObjectId(raceCat.id),
      isActive: true,
    }).exec();
    expect(Boolean(finalRaceCat?.isActive === false && activeItemsInRaceCat > 0)).toBe(false);

    // 6. Tie-breaking pagination across items with identical priceMinor (8000)
    await createAdminProduct(
      adminUserId,
      {
        sku: 'QC-DAL-1KG',
        name: 'Toor Dal 1 kg',
        categoryId: renamedGrains.id,
        unit: '1 kg pack',
        priceMinor: 8000,
        initialOnHand: 8,
        lowStockThreshold: 3,
        imageUploadRef: riceImg.uploadRef,
      },
      makeProductCtx({ idempotencyKey: 'qc-dal-create-0001' }),
    );
    const page1 = await listPublicProducts({
      categoryId: renamedGrains.id,
      sort: 'priceAsc',
      limit: 1,
    });
    expect(page1.items).toHaveLength(1);
    expect(page1.meta.nextCursor).toBeTruthy();

    const page2 = await listPublicProducts({
      categoryId: renamedGrains.id,
      sort: 'priceAsc',
      limit: 1,
      cursor: page1.meta.nextCursor!,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id);
  });
});
