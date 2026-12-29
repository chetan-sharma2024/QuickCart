import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  CreateCategoryInputSchema,
  CreateProductInputSchema,
  InventoryAdjustmentInputSchema,
  PublicProductsQuerySchema,
  UpdateProductInputSchema,
  normalizeSku,
  normalizeSlug,
} from '@quickcart/contracts';
import {
  computeAvailableStock,
  computeCatalogFilterDigest,
  convertCalendarDateRangeToUtcBounds,
  createSignedUploadRef,
  decodeCategoryCursor,
  decodeInventoryHistoryCursor,
  decodeProductCursor,
  deriveIsLowStock,
  deriveStockStatus,
  encodeCategoryCursor,
  encodeInventoryHistoryCursor,
  encodeProductCursor,
  processMediaCleanupJob,
  resolveLocalMidnightUtc,
  toAdminProductDto,
  toPublicCategoryDto,
  toPublicProductDto,
  verifySignedUploadRef,
} from '@quickcart/domain';
import {
  CloudinaryMediaError,
  buildCloudinarySignature,
  buildOptimizedCloudinaryDeliveryUrl,
  inspectRasterImageBytes,
  type CloudinaryMediaTransport,
} from '@quickcart/integrations';

const SAMPLE_HMAC_KEY = 'stage05-unit-test-upload-ref-hmac-key';

describe('Stage 05 Catalog, Media & Inventory Unit Rules', () => {
  it('validates raster image magic bytes and rejects spoofed or SVG payloads', () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    expect(inspectRasterImageBytes(jpegBytes, { declaredMimeType: 'image/jpeg' })).toMatchObject({
      mimeType: 'image/jpeg',
      format: 'jpeg',
    });
    expect(inspectRasterImageBytes(pngBytes, { declaredMimeType: 'image/png' })).toMatchObject({
      mimeType: 'image/png',
      format: 'png',
    });
    expect(inspectRasterImageBytes(webpBytes, { declaredMimeType: 'image/webp' })).toMatchObject({
      mimeType: 'image/webp',
      format: 'webp',
    });

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(() => inspectRasterImageBytes(svgBytes, { declaredMimeType: 'image/svg+xml' })).toThrow(
      /Unsupported image content/i,
    );

    // Declared MIME spoof mismatch (PNG header labeled image/jpeg)
    expect(() => inspectRasterImageBytes(pngBytes, { declaredMimeType: 'image/jpeg' })).toThrow(
      /does not match/i,
    );

    // Oversized binary payload triggers PAYLOAD_TOO_LARGE
    expect(() => inspectRasterImageBytes(jpegBytes, { maxBytes: 4 })).toThrow(
      /exceeds the maximum allowed upload size/i,
    );

    // Empty payload triggers INVALID_IMAGE
    expect(() => inspectRasterImageBytes(new Uint8Array(0))).toThrow(/cannot be empty/i);
  });

  it('builds Cloudinary signatures and f_auto,q_auto delivery URLs deterministically', () => {
    const sig1 = buildCloudinarySignature(
      { timestamp: 1733500000, folder: 'quickcart/product', public_id: 'abc-123' },
      'secret_key',
    );
    const sig2 = buildCloudinarySignature(
      { public_id: 'abc-123', folder: 'quickcart/product', timestamp: 1733500000 },
      'secret_key',
    );
    expect(sig1).toBe(sig2);
    expect(sig1).toMatch(/^[a-f0-9]{40}$/);

    expect(
      buildOptimizedCloudinaryDeliveryUrl(
        'https://res.cloudinary.com/demo/image/upload/v123/quickcart/product/abc.png',
      ),
    ).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v123/quickcart/product/abc.png',
    );

    expect(
      buildOptimizedCloudinaryDeliveryUrl(
        'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v123/quickcart/product/abc.png',
      ),
    ).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v123/quickcart/product/abc.png',
    );
  });

  it('signs and verifies uploadRef claims with actor, purpose, tamper, and expiry guards', () => {
    const actorId = new Types.ObjectId().toHexString();
    const otherActorId = new Types.ObjectId().toHexString();
    const now = new Date('2026-12-07T10:00:00.000Z');
    const expiresAtMs = now.getTime() + 15 * 60_000;

    const ref = createSignedUploadRef(
      {
        actorId,
        purpose: 'product',
        imagePublicId: 'quickcart/product/uuid-1',
        imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/uuid-1.png',
        expiresAtMs,
      },
      SAMPLE_HMAC_KEY,
    );

    const verified = verifySignedUploadRef(ref, {
      expectedActorId: actorId,
      expectedPurpose: 'product',
      hmacKey: SAMPLE_HMAC_KEY,
      now,
    });
    expect(verified.imagePublicId).toBe('quickcart/product/uuid-1');

    // Wrong actor rejected
    expect(() =>
      verifySignedUploadRef(ref, {
        expectedActorId: otherActorId,
        expectedPurpose: 'product',
        hmacKey: SAMPLE_HMAC_KEY,
        now,
      }),
    ).toThrow(/does not match this account or upload purpose/i);

    // Wrong purpose rejected (avatar ref cannot be used for product)
    expect(() =>
      verifySignedUploadRef(ref, {
        expectedActorId: actorId,
        expectedPurpose: 'avatar',
        hmacKey: SAMPLE_HMAC_KEY,
        now,
      }),
    ).toThrow(/does not match this account or upload purpose/i);

    // Tampered signature rejected
    const tampered = `${ref.slice(0, -1)}${ref.endsWith('a') ? 'b' : 'a'}`;
    expect(() =>
      verifySignedUploadRef(tampered, {
        expectedActorId: actorId,
        expectedPurpose: 'product',
        hmacKey: SAMPLE_HMAC_KEY,
        now,
      }),
    ).toThrow(/failed verification/i);

    // Expired uploadRef throws 409 UPLOAD_REF_EXPIRED
    let expiredErr: unknown;
    try {
      verifySignedUploadRef(ref, {
        expectedActorId: actorId,
        expectedPurpose: 'product',
        hmacKey: SAMPLE_HMAC_KEY,
        now: new Date(expiresAtMs + 1000),
      });
    } catch (err: unknown) {
      expiredErr = err;
    }
    expect(expiredErr).toMatchObject({ httpStatus: 409, code: 'UPLOAD_REF_EXPIRED' });
  });

  it('normalizes slugs/SKUs and enforces strict catalog/adjustment schemas', () => {
    expect(normalizeSlug('  Fresh Fruits & Greens!  ')).toBe('fresh-fruits-greens');
    expect(normalizeSku('  veg - tom - 500g ')).toBe('VEG-TOM-500G');

    const catInput = CreateCategoryInputSchema.parse({
      name: '  Dairy & Eggs  ',
      sortOrder: 2,
    });
    expect(catInput.name).toBe('Dairy & Eggs');

    const prodInput = CreateProductInputSchema.parse({
      sku: 'dairy-milk-1l',
      name: '  Whole Milk  ',
      categoryId: new Types.ObjectId().toHexString(),
      unit: '1 L',
      priceMinor: 7200,
      imageUploadRef: 'signed-ref-placeholder-token-1234',
    });
    expect(prodInput.sku).toBe('DAIRY-MILK-1L');
    expect(prodInput.initialOnHand).toBe(0);
    expect(prodInput.lowStockThreshold).toBe(5);

    // Direct stock or SKU mutations on UpdateProductInputSchema are strictly rejected
    expect(() =>
      UpdateProductInputSchema.parse({
        expectedVersion: 0,
        priceMinor: 8000,
        onHand: 999,
      }),
    ).toThrow();
    expect(() =>
      UpdateProductInputSchema.parse({
        expectedVersion: 0,
        priceMinor: 8000,
        sku: 'NEW-SKU',
      }),
    ).toThrow();

    // Query alias normalization maps legacy sort strings cleanly
    expect(PublicProductsQuerySchema.parse({ sort: 'price_asc' }).sort).toBe('priceAsc');
    expect(PublicProductsQuerySchema.parse({ sort: 'price_desc' }).sort).toBe('priceDesc');
    expect(PublicProductsQuerySchema.parse({ sort: 'name_asc' }).sort).toBe('name');

    // Adjustment delta cannot be zero
    expect(() =>
      InventoryAdjustmentInputSchema.parse({
        productId: new Types.ObjectId().toHexString(),
        quantityDelta: 0,
        reason: 'Cycle count correction',
        expectedVersion: 1,
      }),
    ).toThrow(/non-zero integer/i);
  });

  it('computes stock availability, status, low-stock flags, and omits private stock fields from public DTOs', () => {
    expect(computeAvailableStock(12, 5)).toBe(7);
    expect(computeAvailableStock(3, 5)).toBe(0);
    expect(deriveStockStatus(4, true, true)).toBe('in_stock');
    expect(deriveStockStatus(0, true, true)).toBe('out_of_stock');
    expect(deriveStockStatus(4, false, true)).toBe('out_of_stock');
    expect(deriveStockStatus(4, true, false)).toBe('out_of_stock');
    expect(deriveIsLowStock(5, 5)).toBe(true);
    expect(deriveIsLowStock(6, 5)).toBe(false);

    const catId = new Types.ObjectId();
    const itemId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    const now = new Date('2026-12-07T09:00:00.000Z');

    const categoryRecord = {
      _id: catId,
      name: 'Organic Produce',
      normalizedName: 'organic produce',
      slug: 'organic-produce',
      description: 'Fresh harvest',
      sortOrder: 1,
      isActive: true,
      archivedAt: null,
      guardCounter: 0,
      version: 2,
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const itemRecord = {
      _id: itemId,
      sku: 'VEG-AVO-2PC',
      normalizedSku: 'veg-avo-2pc',
      name: 'Hass Avocados',
      description: 'Ripe 2 pack',
      categoryId: catId,
      unit: '2 pcs',
      priceMinor: 19900,
      onHand: 18,
      reserved: 4,
      lowStockThreshold: 5,
      isActive: true,
      isSellable: true,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/avo.webp',
      imagePublicId: 'quickcart/product/internal-secret-id',
      archivedAt: null,
      version: 3,
      createdBy: actorId,
      updatedBy: actorId,
      createdAt: now,
      updatedAt: now,
    };

    const pubCat = toPublicCategoryDto(categoryRecord);
    expect((pubCat as Record<string, unknown>)['version']).toBeUndefined();

    const pubProduct = toPublicProductDto(itemRecord, categoryRecord, 'INR');
    const rawPub = pubProduct as Record<string, unknown>;
    expect(rawPub['stockStatus']).toBe('in_stock');
    expect(rawPub['inStock']).toBe(true);
    expect(rawPub['onHand']).toBeUndefined();
    expect(rawPub['reserved']).toBeUndefined();
    expect(rawPub['available']).toBeUndefined();
    expect(rawPub['lowStockThreshold']).toBeUndefined();
    expect(rawPub['isLowStock']).toBeUndefined();
    expect(rawPub['imagePublicId']).toBeUndefined();
    expect(rawPub['version']).toBeUndefined();

    const adminProduct = toAdminProductDto(itemRecord, categoryRecord, 'INR');
    expect(adminProduct.onHand).toBe(18);
    expect(adminProduct.reserved).toBe(4);
    expect(adminProduct.available).toBe(14);
    expect(adminProduct.isLowStock).toBe(false);
    expect((adminProduct as Record<string, unknown>)['imagePublicId']).toBeUndefined();
  });

  it('encodes/decodes cursors cleanly and rejects stale filter-mismatch cursors', () => {
    const id = new Types.ObjectId();
    const filterHash = computeCatalogFilterDigest({ category: 'produce', sort: 'priceAsc' });
    const otherFilterHash = computeCatalogFilterDigest({ category: 'dairy', sort: 'priceAsc' });

    const catCursor = encodeCategoryCursor({ sortOrder: 3, id }, filterHash);
    expect(decodeCategoryCursor(catCursor, filterHash)).toEqual({ sortOrder: 3, id });
    expect(() => decodeCategoryCursor(catCursor, otherFilterHash)).toThrow(/invalid/i);

    const prodCursor = encodeProductCursor(
      {
        sort: 'priceAsc',
        id,
        createdAt: new Date('2026-12-07T00:00:00.000Z'),
        priceMinor: 4500,
        name: 'Roma Tomatoes',
        onHand: 10,
      },
      filterHash,
    );
    expect(decodeProductCursor(prodCursor, 'priceAsc', filterHash)).toEqual({
      id,
      priceMinor: 4500,
    });
    expect(() => decodeProductCursor(prodCursor, 'priceDesc', filterHash)).toThrow(/invalid/i);
    expect(() => decodeProductCursor(prodCursor, 'priceAsc', otherFilterHash)).toThrow(/invalid/i);

    const histTs = new Date('2026-12-07T08:30:00.000Z');
    const histCursor = encodeInventoryHistoryCursor({ occurredAt: histTs, id }, filterHash);
    expect(decodeInventoryHistoryCursor(histCursor, filterHash)).toEqual({
      occurredAtMs: histTs.getTime(),
      id,
    });
  });

  it('converts store calendar dates to half-open UTC ranges across fractional offsets and DST', () => {
    // Asia/Kolkata (+05:30): 2026-12-07 00:00 IST == 2026-12-06T18:30:00.000Z
    expect(resolveLocalMidnightUtc('2026-12-07', 'Asia/Kolkata').toISOString()).toBe(
      '2026-12-06T18:30:00.000Z',
    );

    const kolkataRange = convertCalendarDateRangeToUtcBounds(
      '2026-12-07',
      '2026-12-07',
      'Asia/Kolkata',
    );
    expect(kolkataRange.startUtc?.toISOString()).toBe('2026-12-06T18:30:00.000Z');
    expect(kolkataRange.endUtc?.toISOString()).toBe('2026-12-07T18:30:00.000Z');

    // America/New_York DST spring-forward date 2026-03-08 (23-hour local day)
    const dstSpringRange = convertCalendarDateRangeToUtcBounds(
      '2026-03-08',
      '2026-03-08',
      'America/New_York',
    );
    expect(dstSpringRange.startUtc?.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(dstSpringRange.endUtc?.toISOString()).toBe('2026-03-09T04:00:00.000Z');

    expect(() =>
      convertCalendarDateRangeToUtcBounds('2026-12-10', '2026-12-07', 'Asia/Kolkata'),
    ).toThrow(/earlier than or equal/i);
  });

  it('leaves Cloudinary assets intact when MediaCleanup reference inspection fails or provider is unavailable', async () => {
    let destroyCalls = 0;
    const mockTransport: CloudinaryMediaTransport = {
      uploadImage() {
        return Promise.reject(new Error('unused'));
      },
      destroyImage() {
        destroyCalls += 1;
        return Promise.reject(
          new CloudinaryMediaError({
            code: 'MEDIA_UNAVAILABLE',
            httpStatus: 503,
            retryable: true,
            message: 'Temporary outage',
          }),
        );
      },
    };

    const itemObjId = new Types.ObjectId();
    const job = {
      _id: new Types.ObjectId(),
      jobType: 'MediaCleanup' as const,
      operationKey: 'media-cleanup:test:fail-ref',
      aggregateType: 'GroceryItem' as const,
      aggregateId: itemObjId,
      payload: {
        publicId: 'quickcart/product/asset-123',
        sourceEntityType: 'GroceryItem' as const,
        sourceEntityId: itemObjId.toHexString(),
      },
      status: 'Pending' as const,
      attemptCount: 0,
      maxAttempts: 5,
      nextAttemptAt: new Date(),
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      resolvedAt: null,
      resolvedBy: null,
      purgeAt: null,
    };

    await expect(
      processMediaCleanupJob(
        job,
        {
          cloudName: 'demo',
          apiKey: 'key',
          apiSecret: 'secret',
        },
        {
          transport: mockTransport,
          checkReferences: () => Promise.reject(new Error('Reference lookup DB timeout')),
        },
      ),
    ).rejects.toThrow(/Reference lookup DB timeout/);
    expect(destroyCalls).toBe(0);

    await expect(
      processMediaCleanupJob(
        job,
        {
          cloudName: 'demo',
          apiKey: 'key',
          apiSecret: 'secret',
        },
        {
          transport: mockTransport,
          checkReferences: () => Promise.resolve({ referenced: false }),
        },
      ),
    ).rejects.toMatchObject({ safeErrorCode: 'MEDIA_UNAVAILABLE', retryable: true });
    expect(destroyCalls).toBe(1);
  });
});
