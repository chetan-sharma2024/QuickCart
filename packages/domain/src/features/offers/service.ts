import { Types } from 'mongoose';
import {
  ActiveGlobalCampaignPublicDtoSchema,
  AvailableCouponDtoSchema,
  BulkProductOfferInputSchema,
  CouponDtoSchema,
  CreateCouponInputSchema,
  CreateGlobalCampaignInputSchema,
  GlobalCampaignDtoSchema,
  ObjectIdSchema,
  UpdateCouponInputSchema,
  UpdateGlobalCampaignInputSchema,
  ValidateCouponInputSchema,
  ValidateCouponResultDtoSchema,
  addSafeMinor,
  multiplySafeMinor,
  normalizeCouponCode,
  type ActiveGlobalCampaignPublicDto,
  type AvailableCouponDto,
  type BulkProductOfferInput,
  type CouponDto,
  type CreateCouponInput,
  type CreateGlobalCampaignInput,
  type GlobalCampaignDto,
  type UpdateCouponInput,
  type UpdateGlobalCampaignInput,
  type ValidateCouponInput,
  type ValidateCouponResultDto,
} from '@quickcart/contracts';
import {
  bulkSetProductOffers,
  createCouponDocument,
  createGlobalCampaignDocument,
  deleteCouponById,
  deleteGlobalCampaignById,
  findActiveGlobalCampaignLean,
  findCouponByCodeLean,
  findCouponByIdLean,
  findGlobalCampaignByIdLean,
  findGroceryItemsByIdsMap,
  findUserByIdLean,
  listAllCouponsLean,
  listAllGlobalCampaignsLean,
  listAvailableCouponsForUserLean,
  updateCouponWithVersion,
  updateGlobalCampaignWithVersion,
  withTransaction,
  type CouponRecord,
  type GlobalCampaignRecord,
  type GroceryItemOfferRecord,
} from '@quickcart/persistence';
import { assertActiveAdminForCatalog, resolveStoreDisplayConfig } from '../catalog/actor.js';
import { OffersDomainError } from './errors.js';
import {
  calculateStackedDiscountsPure,
  evaluateCouponEligibility,
  evaluateProductOfferPrice,
  formatOfferBadgeText,
  isGlobalCampaignLive,
} from './rules.js';

export function toCouponDto(record: CouponRecord): CouponDto {
  return CouponDtoSchema.parse({
    id: record._id.toHexString(),
    code: record.code,
    description: record.description ?? null,
    discountType: record.discountType,
    discountValue: record.discountValue,
    maxDiscountAmountMinor: record.maxDiscountAmountMinor ?? null,
    minCartSubtotalMinor: record.minCartSubtotalMinor ?? null,
    startDate: record.startDate.toISOString(),
    endDate: record.endDate.toISOString(),
    usageLimitTotal: record.usageLimitTotal ?? null,
    usageLimitPerUser: record.usageLimitPerUser ?? null,
    usedCount: record.usedCount,
    scope: record.scope,
    assignedUserIds: record.assignedUserIds.map((id) => id.toHexString()),
    isActive: record.isActive,
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  });
}

export function toAvailableCouponDto(
  record: CouponRecord,
  currency: string,
  remainingUsesForUser: number | null,
): AvailableCouponDto {
  return AvailableCouponDtoSchema.parse({
    id: record._id.toHexString(),
    code: record.code,
    description: record.description ?? null,
    discountType: record.discountType,
    discountValue: record.discountValue,
    maxDiscountAmountMinor: record.maxDiscountAmountMinor ?? null,
    minCartSubtotalMinor: record.minCartSubtotalMinor ?? null,
    endDate: record.endDate.toISOString(),
    scope: record.scope,
    badgeText: formatOfferBadgeText(record.discountType, record.discountValue, currency),
    remainingUsesForUser,
  });
}

export function toGlobalCampaignDto(
  record: GlobalCampaignRecord,
  currency: string,
  now: Date,
): GlobalCampaignDto {
  return GlobalCampaignDtoSchema.parse({
    id: record._id.toHexString(),
    name: record.name,
    description: record.description ?? null,
    bannerText: record.bannerText ?? null,
    discountType: record.discountType,
    discountValue: record.discountValue,
    maxDiscountAmountMinor: record.maxDiscountAmountMinor ?? null,
    startDate: record.startDate.toISOString(),
    endDate: record.endDate.toISOString(),
    isActive: record.isActive,
    isCurrentlyLive: isGlobalCampaignLive(record, now),
    badgeText: formatOfferBadgeText(record.discountType, record.discountValue, currency),
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  });
}

export function toActiveGlobalCampaignPublicDto(
  record: GlobalCampaignRecord,
  currency: string,
): ActiveGlobalCampaignPublicDto {
  return ActiveGlobalCampaignPublicDtoSchema.parse({
    id: record._id.toHexString(),
    name: record.name,
    description: record.description ?? null,
    bannerText: record.bannerText ?? null,
    discountType: record.discountType,
    discountValue: record.discountValue,
    maxDiscountAmountMinor: record.maxDiscountAmountMinor ?? null,
    startDate: record.startDate.toISOString(),
    endDate: record.endDate.toISOString(),
    badgeText: formatOfferBadgeText(record.discountType, record.discountValue, currency),
  });
}

// ---------------------------------------------------------------------------
// Public & Customer Services
// ---------------------------------------------------------------------------

export async function getActiveGlobalCampaignPublic(
  now: Date = new Date(),
): Promise<ActiveGlobalCampaignPublicDto | null> {
  const [{ currency }, campaign] = await Promise.all([
    resolveStoreDisplayConfig(),
    findActiveGlobalCampaignLean(now),
  ]);
  if (!campaign) {
    return null;
  }
  return toActiveGlobalCampaignPublicDto(campaign, currency);
}

export async function listAvailableCouponsForUser(
  userId: string,
  now: Date = new Date(),
): Promise<AvailableCouponDto[]> {
  if (!ObjectIdSchema.safeParse(userId).success) {
    throw new OffersDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sign in to view available coupons.',
    });
  }
  const [{ currency }, coupons] = await Promise.all([
    resolveStoreDisplayConfig(),
    listAvailableCouponsForUserLean(userId, now),
  ]);

  const result: AvailableCouponDto[] = [];
  for (const coupon of coupons) {
    // Check usage limits without rejecting for minCartSubtotal (so user sees eligible promos)
    if (
      coupon.usageLimitTotal !== null &&
      coupon.usageLimitTotal !== undefined &&
      coupon.usedCount >= coupon.usageLimitTotal
    ) {
      continue;
    }
    const userEntry = coupon.userUsage?.find((item) => item.userId.toHexString() === userId);
    const usedByUser = userEntry?.count ?? 0;
    let remainingUsesForUser: number | null = null;
    if (coupon.usageLimitPerUser !== null && coupon.usageLimitPerUser !== undefined) {
      remainingUsesForUser = coupon.usageLimitPerUser - usedByUser;
      if (remainingUsesForUser <= 0) {
        continue;
      }
    }
    result.push(toAvailableCouponDto(coupon, currency, remainingUsesForUser));
  }
  return result;
}

/**
 * Authoritative server-side coupon validation against live DB prices, active product offers,
 * active global campaign, user scope, usage limits, and minCartSubtotal.
 */
export async function validateCouponForCart(
  userId: string,
  rawInput: ValidateCouponInput,
  now: Date = new Date(),
): Promise<ValidateCouponResultDto> {
  if (!ObjectIdSchema.safeParse(userId).success) {
    throw new OffersDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sign in to apply a coupon code.',
    });
  }
  const user = await findUserByIdLean(userId);
  if (!user || user.status !== 'Active') {
    throw new OffersDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'An active account is required to apply coupons.',
    });
  }

  const input = ValidateCouponInputSchema.parse(rawInput);
  const normalizedCode = normalizeCouponCode(input.code);

  const [{ currency }, coupon, globalCampaign, productsById] = await Promise.all([
    resolveStoreDisplayConfig(),
    findCouponByCodeLean(normalizedCode),
    findActiveGlobalCampaignLean(now),
    findGroceryItemsByIdsMap(input.items.map((item) => new Types.ObjectId(item.productId))),
  ]);

  if (!coupon) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: `Coupon code "${normalizedCode}" was not found.`,
    });
  }

  const offerLines: Array<{
    priceMinor: number;
    quantity: number;
    offer?: GroceryItemOfferRecord | null;
  }> = [];
  let afterProductSubtotalMinor = 0;

  for (const item of input.items) {
    const product = productsById.get(item.productId);
    if (!product || !product.isActive || !product.isSellable) {
      continue;
    }
    const evalOffer = evaluateProductOfferPrice(product.priceMinor, product.offer, currency, now);
    offerLines.push({
      priceMinor: product.priceMinor,
      quantity: item.quantity,
      offer: product.offer,
    });
    afterProductSubtotalMinor = addSafeMinor(
      afterProductSubtotalMinor,
      multiplySafeMinor(evalOffer.effectiveUnitPriceMinor, item.quantity),
    );
  }

  if (offerLines.length === 0 || afterProductSubtotalMinor <= 0) {
    throw new OffersDomainError({
      httpStatus: 400,
      code: 'INVALID_OFFER_CONFIG',
      message: 'Add at least one available grocery item to validate a coupon.',
    });
  }

  const preCouponBreakdown = calculateStackedDiscountsPure({
    lines: offerLines,
    globalCampaign,
    couponDiscountMinor: 0,
    currency,
    now,
  });

  const eligibility = evaluateCouponEligibility({
    coupon,
    userId,
    eligibleSubtotalMinor: preCouponBreakdown.afterGlobalSubtotalMinor,
    currency,
    now,
  });

  if (!eligibility.eligible) {
    throw new OffersDomainError({
      httpStatus: 409,
      code: eligibility.code,
      message: eligibility.message,
    });
  }

  const finalBreakdown = calculateStackedDiscountsPure({
    lines: offerLines,
    globalCampaign,
    couponDiscountMinor: eligibility.discountMinor,
    couponId: coupon._id.toHexString(),
    couponCode: coupon.code,
    currency,
    now,
  });

  const savedMajor = (finalBreakdown.couponDiscountMinor / 100).toFixed(
    finalBreakdown.couponDiscountMinor % 100 === 0 ? 0 : 2,
  );
  const symbol = currency === 'INR' ? '₹' : `${currency} `;

  return ValidateCouponResultDtoSchema.parse({
    valid: true,
    coupon: toAvailableCouponDto(coupon, currency, eligibility.remainingUsesForUser),
    discountAmountMinor: finalBreakdown.couponDiscountMinor,
    breakdown: finalBreakdown,
    message: `Coupon ${coupon.code} applied! You save ${symbol}${savedMajor}.`,
  });
}

// ---------------------------------------------------------------------------
// Admin Coupon Management
// ---------------------------------------------------------------------------

export async function listAdminCoupons(actorId: string): Promise<CouponDto[]> {
  await assertActiveAdminForCatalog(actorId);
  const rows = await listAllCouponsLean();
  return rows.map(toCouponDto);
}

export async function getAdminCouponById(actorId: string, couponId: string): Promise<CouponDto> {
  await assertActiveAdminForCatalog(actorId);
  if (!ObjectIdSchema.safeParse(couponId).success) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }
  const row = await findCouponByIdLean(couponId);
  if (!row) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }
  return toCouponDto(row);
}

export async function createAdminCoupon(
  actorId: string,
  rawInput: CreateCouponInput,
): Promise<CouponDto> {
  const actor = await assertActiveAdminForCatalog(actorId);
  const input = CreateCouponInputSchema.parse(rawInput);

  const created = await createCouponDocument({
    code: input.code,
    description: input.description ?? null,
    discountType: input.discountType,
    discountValue: input.discountValue,
    maxDiscountAmountMinor: input.maxDiscountAmountMinor ?? null,
    minCartSubtotalMinor: input.minCartSubtotalMinor ?? null,
    startDate: new Date(input.startDate),
    endDate: new Date(input.endDate),
    usageLimitTotal: input.usageLimitTotal ?? null,
    usageLimitPerUser: input.usageLimitPerUser ?? null,
    scope: input.scope,
    assignedUserIds: input.assignedUserIds.map((id) => new Types.ObjectId(id)),
    isActive: input.isActive,
    actorId: actor._id,
  });

  if (!created.created) {
    throw new OffersDomainError({
      httpStatus: 409,
      code: 'COUPON_CODE_EXISTS',
      message: `A coupon with code "${input.code}" already exists.`,
    });
  }

  return toCouponDto(created.record);
}

export async function updateAdminCoupon(
  actorId: string,
  couponId: string,
  rawInput: UpdateCouponInput,
): Promise<CouponDto> {
  const actor = await assertActiveAdminForCatalog(actorId);
  if (!ObjectIdSchema.safeParse(couponId).success) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }
  const input = UpdateCouponInputSchema.parse(rawInput);
  const existing = await findCouponByIdLean(couponId);
  if (!existing) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }

  const nextStart = input.startDate ? new Date(input.startDate) : existing.startDate;
  const nextEnd = input.endDate ? new Date(input.endDate) : existing.endDate;
  if (nextEnd.getTime() <= nextStart.getTime()) {
    throw new OffersDomainError({
      httpStatus: 400,
      code: 'INVALID_OFFER_CONFIG',
      message: 'Coupon end date must be after start date.',
    });
  }
  const nextType = input.discountType ?? existing.discountType;
  const nextVal = input.discountValue ?? existing.discountValue;
  if (nextType === 'PERCENTAGE' && nextVal > 95) {
    throw new OffersDomainError({
      httpStatus: 400,
      code: 'INVALID_OFFER_CONFIG',
      message: 'Percentage coupon discount must be between 1 and 95.',
    });
  }
  const nextScope = input.scope ?? existing.scope;
  const nextAssigned =
    input.assignedUserIds !== undefined
      ? input.assignedUserIds.map((id) => new Types.ObjectId(id))
      : existing.assignedUserIds;
  if (nextScope === 'SPECIFIC_USERS' && nextAssigned.length === 0) {
    throw new OffersDomainError({
      httpStatus: 400,
      code: 'INVALID_OFFER_CONFIG',
      message: 'Assign at least one user when scope is SPECIFIC_USERS.',
    });
  }

  const result = await updateCouponWithVersion({
    couponId: new Types.ObjectId(couponId),
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    actorId: actor._id,
    updates: {
      ...(input.code !== undefined ? { code: input.code } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.discountType !== undefined ? { discountType: input.discountType } : {}),
      ...(input.discountValue !== undefined ? { discountValue: input.discountValue } : {}),
      ...(input.maxDiscountAmountMinor !== undefined
        ? { maxDiscountAmountMinor: input.maxDiscountAmountMinor }
        : {}),
      ...(input.minCartSubtotalMinor !== undefined
        ? { minCartSubtotalMinor: input.minCartSubtotalMinor }
        : {}),
      ...(input.startDate !== undefined ? { startDate: new Date(input.startDate) } : {}),
      ...(input.endDate !== undefined ? { endDate: new Date(input.endDate) } : {}),
      ...(input.usageLimitTotal !== undefined ? { usageLimitTotal: input.usageLimitTotal } : {}),
      ...(input.usageLimitPerUser !== undefined
        ? { usageLimitPerUser: input.usageLimitPerUser }
        : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.assignedUserIds !== undefined
        ? { assignedUserIds: nextScope === 'SPECIFIC_USERS' ? nextAssigned : [] }
        : nextScope === 'ALL_USERS'
          ? { assignedUserIds: [] }
          : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    },
  });

  if (!result.updated) {
    if (result.reason === 'DUPLICATE_CODE') {
      throw new OffersDomainError({
        httpStatus: 409,
        code: 'COUPON_CODE_EXISTS',
        message: 'Another coupon already uses that code.',
      });
    }
    if (result.reason === 'VERSION_CONFLICT') {
      throw new OffersDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'This coupon was modified concurrently. Reload and retry.',
      });
    }
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }

  return toCouponDto(result.record);
}

export async function deleteAdminCoupon(actorId: string, couponId: string): Promise<void> {
  await assertActiveAdminForCatalog(actorId);
  if (!ObjectIdSchema.safeParse(couponId).success) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }
  const deleted = await deleteCouponById(new Types.ObjectId(couponId));
  if (!deleted) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'COUPON_NOT_FOUND',
      message: 'Coupon not found.',
    });
  }
}

// ---------------------------------------------------------------------------
// Admin Global Promotional Campaigns
// ---------------------------------------------------------------------------

export async function listAdminGlobalCampaigns(
  actorId: string,
  now: Date = new Date(),
): Promise<GlobalCampaignDto[]> {
  await assertActiveAdminForCatalog(actorId);
  const [{ currency }, rows] = await Promise.all([
    resolveStoreDisplayConfig(),
    listAllGlobalCampaignsLean(),
  ]);
  return rows.map((row) => toGlobalCampaignDto(row, currency, now));
}

export async function createAdminGlobalCampaign(
  actorId: string,
  rawInput: CreateGlobalCampaignInput,
  now: Date = new Date(),
): Promise<GlobalCampaignDto> {
  const input = CreateGlobalCampaignInputSchema.parse(rawInput);
  let createdDto: GlobalCampaignDto | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminForCatalog(actorId, session);
    const { currency } = await resolveStoreDisplayConfig(session);
    const record = await createGlobalCampaignDocument(
      {
        name: input.name,
        description: input.description ?? null,
        bannerText: input.bannerText ?? null,
        discountType: input.discountType,
        discountValue: input.discountValue,
        maxDiscountAmountMinor: input.maxDiscountAmountMinor ?? null,
        startDate: new Date(input.startDate),
        endDate: new Date(input.endDate),
        isActive: input.isActive,
        actorId: actor._id,
      },
      session,
    );
    createdDto = toGlobalCampaignDto(record, currency, now);
  });

  if (!createdDto) {
    throw new Error('Failed to create global campaign');
  }
  return createdDto;
}

export async function updateAdminGlobalCampaign(
  actorId: string,
  campaignId: string,
  rawInput: UpdateGlobalCampaignInput,
  now: Date = new Date(),
): Promise<GlobalCampaignDto> {
  if (!ObjectIdSchema.safeParse(campaignId).success) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'CAMPAIGN_NOT_FOUND',
      message: 'Global campaign not found.',
    });
  }
  const input = UpdateGlobalCampaignInputSchema.parse(rawInput);
  let updatedDto: GlobalCampaignDto | undefined;

  await withTransaction(async (session) => {
    const actor = await assertActiveAdminForCatalog(actorId, session);
    const { currency } = await resolveStoreDisplayConfig(session);
    const existing = await findGlobalCampaignByIdLean(campaignId, session);
    if (!existing) {
      throw new OffersDomainError({
        httpStatus: 404,
        code: 'CAMPAIGN_NOT_FOUND',
        message: 'Global campaign not found.',
      });
    }

    const nextStart = input.startDate ? new Date(input.startDate) : existing.startDate;
    const nextEnd = input.endDate ? new Date(input.endDate) : existing.endDate;
    if (nextEnd.getTime() <= nextStart.getTime()) {
      throw new OffersDomainError({
        httpStatus: 400,
        code: 'INVALID_OFFER_CONFIG',
        message: 'Campaign end date must be after start date.',
      });
    }
    const nextType = input.discountType ?? existing.discountType;
    const nextVal = input.discountValue ?? existing.discountValue;
    if (nextType === 'PERCENTAGE' && nextVal > 95) {
      throw new OffersDomainError({
        httpStatus: 400,
        code: 'INVALID_OFFER_CONFIG',
        message: 'Percentage campaign discount must be between 1 and 95.',
      });
    }

    const res = await updateGlobalCampaignWithVersion(
      {
        campaignId: new Types.ObjectId(campaignId),
        ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
        actorId: actor._id,
        updates: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.bannerText !== undefined ? { bannerText: input.bannerText } : {}),
          ...(input.discountType !== undefined ? { discountType: input.discountType } : {}),
          ...(input.discountValue !== undefined ? { discountValue: input.discountValue } : {}),
          ...(input.maxDiscountAmountMinor !== undefined
            ? { maxDiscountAmountMinor: input.maxDiscountAmountMinor }
            : {}),
          ...(input.startDate !== undefined ? { startDate: new Date(input.startDate) } : {}),
          ...(input.endDate !== undefined ? { endDate: new Date(input.endDate) } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      },
      session,
    );

    if (!res.updated) {
      throw new OffersDomainError({
        httpStatus: res.reason === 'VERSION_CONFLICT' ? 409 : 404,
        code: res.reason === 'VERSION_CONFLICT' ? 'VERSION_CONFLICT' : 'CAMPAIGN_NOT_FOUND',
        message:
          res.reason === 'VERSION_CONFLICT'
            ? 'Campaign changed concurrently. Reload and retry.'
            : 'Global campaign not found.',
      });
    }
    updatedDto = toGlobalCampaignDto(res.record, currency, now);
  });

  if (!updatedDto) {
    throw new Error('Failed to update global campaign');
  }
  return updatedDto;
}

export async function deleteAdminGlobalCampaign(
  actorId: string,
  campaignId: string,
): Promise<void> {
  await assertActiveAdminForCatalog(actorId);
  if (!ObjectIdSchema.safeParse(campaignId).success) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'CAMPAIGN_NOT_FOUND',
      message: 'Global campaign not found.',
    });
  }
  const deleted = await deleteGlobalCampaignById(new Types.ObjectId(campaignId));
  if (!deleted) {
    throw new OffersDomainError({
      httpStatus: 404,
      code: 'CAMPAIGN_NOT_FOUND',
      message: 'Global campaign not found.',
    });
  }
}

// ---------------------------------------------------------------------------
// Admin Bulk / Single Product Offer Toggle
// ---------------------------------------------------------------------------

export async function bulkUpdateAdminProductOffers(
  actorId: string,
  rawInput: BulkProductOfferInput,
): Promise<{ matchedCount: number; modifiedCount: number }> {
  const actor = await assertActiveAdminForCatalog(actorId);
  const input = BulkProductOfferInputSchema.parse(rawInput);

  const productIds = input.productIds.map((id) => new Types.ObjectId(id));
  const offerRecord: GroceryItemOfferRecord = {
    isActive: input.offer.isActive,
    discountType: input.offer.discountType,
    discountValue: input.offer.discountValue,
    salePriceMinor: input.offer.salePriceMinor ?? null,
    label: input.offer.label ?? null,
    startDate: input.offer.startDate ? new Date(input.offer.startDate) : null,
    endDate: input.offer.endDate ? new Date(input.offer.endDate) : null,
  };

  return bulkSetProductOffers({
    productIds,
    offer: offerRecord,
    actorId: actor._id,
  });
}
