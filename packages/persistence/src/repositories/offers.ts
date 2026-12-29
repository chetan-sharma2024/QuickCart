import { Types } from 'mongoose';
import {
  normalizeCouponCode,
  type CouponScope,
  type OfferDiscountType,
} from '@quickcart/contracts';
import { CouponModel, type CouponAttrs } from '../models/CouponModel.js';
import {
  GlobalCampaignModel,
  type GlobalCampaignAttrs,
} from '../models/GlobalCampaignModel.js';
import {
  GroceryItemModel,
  type GroceryItemOfferRecord,
} from '../models/GroceryItemModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export type CouponRecord = CouponAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type GlobalCampaignRecord = GlobalCampaignAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

// ---------------------------------------------------------------------------
// Coupons
// ---------------------------------------------------------------------------

export async function listAllCouponsLean(session?: PersistenceSession): Promise<CouponRecord[]> {
  return CouponModel.find({}, null, session ? { session } : undefined)
    .sort({ createdAt: -1, _id: -1 })
    .lean<CouponRecord[]>()
    .exec();
}

export async function findCouponByIdLean(
  couponId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<CouponRecord | null> {
  const objectId = typeof couponId === 'string' ? new Types.ObjectId(couponId) : couponId;
  return CouponModel.findById(objectId, null, session ? { session } : undefined)
    .lean<CouponRecord>()
    .exec();
}

export async function findCouponByCodeLean(
  rawCode: string,
  session?: PersistenceSession,
): Promise<CouponRecord | null> {
  const code = normalizeCouponCode(rawCode);
  return CouponModel.findOne({ code }, null, session ? { session } : undefined)
    .lean<CouponRecord>()
    .exec();
}

export async function listAvailableCouponsForUserLean(
  userId: string | Types.ObjectId,
  now: Date,
  session?: PersistenceSession,
): Promise<CouponRecord[]> {
  const userObjId = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
  return CouponModel.find(
    {
      isActive: true,
      startDate: { $lte: now },
      endDate: { $gte: now },
      $or: [
        { scope: 'ALL_USERS' },
        { scope: 'SPECIFIC_USERS', assignedUserIds: userObjId },
      ],
    },
    null,
    session ? { session } : undefined,
  )
    .sort({ endDate: 1, createdAt: -1 })
    .lean<CouponRecord[]>()
    .exec();
}

export interface CreateCouponRecordInput {
  code: string;
  description?: string | null;
  discountType: OfferDiscountType;
  discountValue: number;
  maxDiscountAmountMinor?: number | null;
  minCartSubtotalMinor?: number | null;
  startDate: Date;
  endDate: Date;
  usageLimitTotal?: number | null;
  usageLimitPerUser?: number | null;
  scope: CouponScope;
  assignedUserIds: Types.ObjectId[];
  isActive: boolean;
  actorId: Types.ObjectId;
}

export async function createCouponDocument(
  input: CreateCouponRecordInput,
  session?: PersistenceSession,
): Promise<{ created: true; record: CouponRecord } | { created: false; reason: 'DUPLICATE_CODE' }> {
  try {
    const doc = new CouponModel({
      code: normalizeCouponCode(input.code),
      description: input.description ?? null,
      discountType: input.discountType,
      discountValue: input.discountValue,
      maxDiscountAmountMinor: input.maxDiscountAmountMinor ?? null,
      minCartSubtotalMinor: input.minCartSubtotalMinor ?? null,
      startDate: input.startDate,
      endDate: input.endDate,
      usageLimitTotal: input.usageLimitTotal ?? null,
      usageLimitPerUser: input.usageLimitPerUser ?? null,
      usedCount: 0,
      userUsage: [],
      scope: input.scope,
      assignedUserIds: input.scope === 'SPECIFIC_USERS' ? input.assignedUserIds : [],
      isActive: input.isActive,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      version: 0,
    });
    const saved = await doc.save(session ? { session } : undefined);
    return { created: true, record: saved.toObject() as CouponRecord };
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      return { created: false, reason: 'DUPLICATE_CODE' };
    }
    throw error;
  }
}

export interface UpdateCouponRecordInput {
  couponId: Types.ObjectId;
  expectedVersion?: number;
  actorId: Types.ObjectId;
  updates: Partial<{
    code: string;
    description: string | null;
    discountType: OfferDiscountType;
    discountValue: number;
    maxDiscountAmountMinor: number | null;
    minCartSubtotalMinor: number | null;
    startDate: Date;
    endDate: Date;
    usageLimitTotal: number | null;
    usageLimitPerUser: number | null;
    scope: CouponScope;
    assignedUserIds: Types.ObjectId[];
    isActive: boolean;
  }>;
}

export async function updateCouponWithVersion(
  input: UpdateCouponRecordInput,
  session?: PersistenceSession,
): Promise<
  | { updated: true; record: CouponRecord }
  | { updated: false; reason: 'NOT_FOUND' | 'VERSION_CONFLICT' | 'DUPLICATE_CODE' }
> {
  const filter: Record<string, unknown> = { _id: input.couponId };
  if (input.expectedVersion !== undefined) {
    filter.version = input.expectedVersion;
  }
  const setPayload: Record<string, unknown> = {
    updatedBy: input.actorId,
  };
  for (const [key, value] of Object.entries(input.updates)) {
    if (value !== undefined) {
      setPayload[key] = key === 'code' && typeof value === 'string' ? normalizeCouponCode(value) : value;
    }
  }

  try {
    const updated = await CouponModel.findOneAndUpdate(
      filter,
      { $set: setPayload, $inc: { version: 1 } },
      { new: true, runValidators: true, ...(session ? { session } : {}) },
    )
      .lean<CouponRecord>()
      .exec();

    if (updated) {
      return { updated: true, record: updated };
    }

    const exists = await CouponModel.findById(input.couponId, { _id: 1 }, session ? { session } : undefined)
      .lean()
      .exec();
    return { updated: false, reason: exists ? 'VERSION_CONFLICT' : 'NOT_FOUND' };
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      return { updated: false, reason: 'DUPLICATE_CODE' };
    }
    throw error;
  }
}

export async function deleteCouponById(
  couponId: Types.ObjectId,
  session?: PersistenceSession,
): Promise<boolean> {
  const res = await CouponModel.findByIdAndDelete(couponId, session ? { session } : undefined)
    .lean()
    .exec();
  return res !== null;
}

/**
 * Atomically increments coupon `usedCount` and per-user usage count while enforcing
 * `isActive`, validity window, `usageLimitTotal`, and `usageLimitPerUser` inside a single
 * conditional MongoDB update. Safe against concurrent checkouts.
 */
export async function redeemCouponAtomic(
  input: {
    couponId: Types.ObjectId;
    userId: Types.ObjectId;
    now: Date;
    session?: PersistenceSession;
  },
): Promise<{ redeemed: true; record: CouponRecord } | { redeemed: false }> {
  const { couponId, userId, now, session } = input;
  const opts = { new: true, ...(session ? { session } : {}) };

  const baseFilter: Record<string, unknown> = {
    _id: couponId,
    isActive: true,
    startDate: { $lte: now },
    endDate: { $gte: now },
    $or: [{ scope: 'ALL_USERS' }, { scope: 'SPECIFIC_USERS', assignedUserIds: userId }],
    $expr: {
      $or: [
        { $eq: [{ $ifNull: ['$usageLimitTotal', null] }, null] },
        { $lt: ['$usedCount', '$usageLimitTotal'] },
      ],
    },
  };

  // Attempt 1: User already has an entry in `userUsage`
  const incExisting = await CouponModel.findOneAndUpdate(
    {
      ...baseFilter,
      userUsage: { $elemMatch: { userId } },
      $and: [
        {
          $expr: {
            $or: [
              { $eq: [{ $ifNull: ['$usageLimitPerUser', null] }, null] },
              {
                $lt: [
                  {
                    $let: {
                      vars: {
                        matched: {
                          $first: {
                            $filter: {
                              input: '$userUsage',
                              as: 'entry',
                              cond: { $eq: ['$$entry.userId', userId] },
                            },
                          },
                        },
                      },
                      in: { $ifNull: ['$$matched.count', 0] },
                    },
                  },
                  '$usageLimitPerUser',
                ],
              },
            ],
          },
        },
      ],
    },
    {
      $inc: {
        usedCount: 1,
        'userUsage.$.count': 1,
      },
    },
    opts,
  )
    .lean<CouponRecord>()
    .exec();

  if (incExisting) {
    return { redeemed: true, record: incExisting };
  }

  // Attempt 2: First redemption for this user on this coupon
  const pushFirst = await CouponModel.findOneAndUpdate(
    {
      ...baseFilter,
      'userUsage.userId': { $ne: userId },
      $and: [
        {
          $expr: {
            $or: [
              { $eq: [{ $ifNull: ['$usageLimitPerUser', null] }, null] },
              { $gte: ['$usageLimitPerUser', 1] },
            ],
          },
        },
      ],
    },
    {
      $inc: { usedCount: 1 },
      $push: { userUsage: { userId, count: 1 } },
    },
    opts,
  )
    .lean<CouponRecord>()
    .exec();

  if (pushFirst) {
    return { redeemed: true, record: pushFirst };
  }

  return { redeemed: false };
}

// ---------------------------------------------------------------------------
// Global Promotional Campaigns
// ---------------------------------------------------------------------------

export async function listAllGlobalCampaignsLean(
  session?: PersistenceSession,
): Promise<GlobalCampaignRecord[]> {
  return GlobalCampaignModel.find({}, null, session ? { session } : undefined)
    .sort({ isActive: -1, createdAt: -1, _id: -1 })
    .lean<GlobalCampaignRecord[]>()
    .exec();
}

export async function findGlobalCampaignByIdLean(
  campaignId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<GlobalCampaignRecord | null> {
  const objectId = typeof campaignId === 'string' ? new Types.ObjectId(campaignId) : campaignId;
  return GlobalCampaignModel.findById(objectId, null, session ? { session } : undefined)
    .lean<GlobalCampaignRecord>()
    .exec();
}

/**
 * Returns the single currently active & live global campaign (within [startDate, endDate]),
 * choosing the most recently updated if somehow multiple exist.
 */
export async function findActiveGlobalCampaignLean(
  now: Date,
  session?: PersistenceSession,
): Promise<GlobalCampaignRecord | null> {
  return GlobalCampaignModel.findOne(
    {
      isActive: true,
      startDate: { $lte: now },
      endDate: { $gte: now },
    },
    null,
    session ? { session } : undefined,
  )
    .sort({ updatedAt: -1, _id: -1 })
    .lean<GlobalCampaignRecord>()
    .exec();
}

export async function deactivateOtherGlobalCampaigns(
  keepCampaignId: Types.ObjectId | null,
  actorId: Types.ObjectId,
  session?: PersistenceSession,
): Promise<void> {
  const filter: Record<string, unknown> = { isActive: true };
  if (keepCampaignId) {
    filter._id = { $ne: keepCampaignId };
  }
  await GlobalCampaignModel.updateMany(
    filter,
    { $set: { isActive: false, updatedBy: actorId }, $inc: { version: 1 } },
    session ? { session } : undefined,
  ).exec();
}

export interface CreateGlobalCampaignRecordInput {
  name: string;
  description?: string | null;
  bannerText?: string | null;
  discountType: OfferDiscountType;
  discountValue: number;
  maxDiscountAmountMinor?: number | null;
  startDate: Date;
  endDate: Date;
  isActive: boolean;
  actorId: Types.ObjectId;
}

export async function createGlobalCampaignDocument(
  input: CreateGlobalCampaignRecordInput,
  session?: PersistenceSession,
): Promise<GlobalCampaignRecord> {
  if (input.isActive) {
    await deactivateOtherGlobalCampaigns(null, input.actorId, session);
  }
  const doc = new GlobalCampaignModel({
    name: input.name,
    description: input.description ?? null,
    bannerText: input.bannerText ?? null,
    discountType: input.discountType,
    discountValue: input.discountValue,
    maxDiscountAmountMinor: input.maxDiscountAmountMinor ?? null,
    startDate: input.startDate,
    endDate: input.endDate,
    isActive: input.isActive,
    createdBy: input.actorId,
    updatedBy: input.actorId,
    version: 0,
  });
  const saved = await doc.save(session ? { session } : undefined);
  return saved.toObject() as GlobalCampaignRecord;
}

export interface UpdateGlobalCampaignRecordInput {
  campaignId: Types.ObjectId;
  expectedVersion?: number;
  actorId: Types.ObjectId;
  updates: Partial<{
    name: string;
    description: string | null;
    bannerText: string | null;
    discountType: OfferDiscountType;
    discountValue: number;
    maxDiscountAmountMinor: number | null;
    startDate: Date;
    endDate: Date;
    isActive: boolean;
  }>;
}

export async function updateGlobalCampaignWithVersion(
  input: UpdateGlobalCampaignRecordInput,
  session?: PersistenceSession,
): Promise<
  | { updated: true; record: GlobalCampaignRecord }
  | { updated: false; reason: 'NOT_FOUND' | 'VERSION_CONFLICT' }
> {
  if (input.updates.isActive === true) {
    await deactivateOtherGlobalCampaigns(input.campaignId, input.actorId, session);
  }

  const filter: Record<string, unknown> = { _id: input.campaignId };
  if (input.expectedVersion !== undefined) {
    filter.version = input.expectedVersion;
  }
  const setPayload: Record<string, unknown> = { updatedBy: input.actorId };
  for (const [key, value] of Object.entries(input.updates)) {
    if (value !== undefined) {
      setPayload[key] = value;
    }
  }

  const updated = await GlobalCampaignModel.findOneAndUpdate(
    filter,
    { $set: setPayload, $inc: { version: 1 } },
    { new: true, runValidators: true, ...(session ? { session } : {}) },
  )
    .lean<GlobalCampaignRecord>()
    .exec();

  if (updated) {
    return { updated: true, record: updated };
  }

  const exists = await GlobalCampaignModel.findById(
    input.campaignId,
    { _id: 1 },
    session ? { session } : undefined,
  )
    .lean()
    .exec();
  return { updated: false, reason: exists ? 'VERSION_CONFLICT' : 'NOT_FOUND' };
}

export async function deleteGlobalCampaignById(
  campaignId: Types.ObjectId,
  session?: PersistenceSession,
): Promise<boolean> {
  const res = await GlobalCampaignModel.findByIdAndDelete(
    campaignId,
    session ? { session } : undefined,
  )
    .lean()
    .exec();
  return res !== null;
}

// ---------------------------------------------------------------------------
// Targeted Product Offers (embedded on GroceryItem)
// ---------------------------------------------------------------------------

export async function bulkSetProductOffers(
  input: {
    productIds: Types.ObjectId[];
    offer: GroceryItemOfferRecord | null;
    actorId: Types.ObjectId;
    session?: PersistenceSession;
  },
): Promise<{ matchedCount: number; modifiedCount: number }> {
  const result = await GroceryItemModel.updateMany(
    { _id: { $in: input.productIds } },
    {
      $set: {
        offer: input.offer,
        updatedBy: input.actorId,
      },
      $inc: { version: 1 },
    },
    input.session ? { session: input.session } : undefined,
  ).exec();
  return {
    matchedCount: result.matchedCount,
    modifiedCount: result.modifiedCount,
  };
}
