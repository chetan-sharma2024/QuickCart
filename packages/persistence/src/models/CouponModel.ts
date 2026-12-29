import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  COUPON_SCOPES,
  OFFER_DISCOUNT_TYPES,
  normalizeCouponCode,
  type CouponScope,
  type OfferDiscountType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface CouponUserUsageRecord {
  userId: Types.ObjectId;
  count: number;
}

export interface CouponAttrs {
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
  usedCount: number;
  userUsage: CouponUserUsageRecord[];
  scope: CouponScope;
  assignedUserIds: Types.ObjectId[];
  isActive: boolean;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type CouponDocument = HydratedDocument<CouponAttrs>;

const CouponUserUsageSubSchema = new Schema<CouponUserUsageRecord>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    count: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'count must be a non-negative safe integer',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const CouponSchema = new Schema<CouponAttrs>(
  {
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 2,
      maxlength: 32,
    },
    description: { type: String, trim: true, maxlength: 300, default: null },
    discountType: { type: String, required: true, enum: OFFER_DISCOUNT_TYPES },
    discountValue: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'discountValue must be a positive safe integer',
      },
    },
    maxDiscountAmountMinor: {
      type: Number,
      default: null,
      min: 1,
      validate: {
        validator: (value: number | null | undefined) =>
          value === null || value === undefined || (Number.isSafeInteger(value) && value >= 1),
        message: 'maxDiscountAmountMinor must be a positive safe integer',
      },
    },
    minCartSubtotalMinor: {
      type: Number,
      default: null,
      min: 0,
      validate: {
        validator: (value: number | null | undefined) =>
          value === null || value === undefined || (Number.isSafeInteger(value) && value >= 0),
        message: 'minCartSubtotalMinor must be a non-negative safe integer',
      },
    },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    usageLimitTotal: {
      type: Number,
      default: null,
      min: 1,
      validate: {
        validator: (value: number | null | undefined) =>
          value === null || value === undefined || (Number.isSafeInteger(value) && value >= 1),
        message: 'usageLimitTotal must be a positive safe integer',
      },
    },
    usageLimitPerUser: {
      type: Number,
      default: null,
      min: 1,
      validate: {
        validator: (value: number | null | undefined) =>
          value === null || value === undefined || (Number.isSafeInteger(value) && value >= 1),
        message: 'usageLimitPerUser must be a positive safe integer',
      },
    },
    usedCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'usedCount must be a non-negative safe integer',
      },
    },
    userUsage: {
      type: [CouponUserUsageSubSchema],
      required: true,
      default: [],
    },
    scope: {
      type: String,
      required: true,
      enum: COUPON_SCOPES,
      default: 'ALL_USERS',
    },
    assignedUserIds: {
      type: [Schema.Types.ObjectId],
      required: true,
      default: [],
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    createdBy: { type: Schema.Types.ObjectId, required: true },
    updatedBy: { type: Schema.Types.ObjectId, required: true },
    version: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'version must be a non-negative safe integer',
      },
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'coupons',
  },
);

CouponSchema.pre('validate', function () {
  if (this.code) {
    this.code = normalizeCouponCode(this.code);
  }
  if (this.startDate && this.endDate && this.endDate.getTime() <= this.startDate.getTime()) {
    this.invalidate('endDate', 'Coupon endDate must be after startDate');
  }
  if (this.discountType === 'PERCENTAGE' && this.discountValue > 95) {
    this.invalidate('discountValue', 'Percentage coupon discount cannot exceed 95%');
  }
});

CouponSchema.index({ code: 1 }, { name: 'coupons_code_uq', unique: true });
CouponSchema.index(
  { isActive: 1, scope: 1, startDate: 1, endDate: 1 },
  { name: 'coupons_active_scope_window_idx' },
);
CouponSchema.index({ assignedUserIds: 1, isActive: 1 }, { name: 'coupons_assigned_users_idx' });

export const CouponModel: Model<CouponAttrs> =
  (mongoose.models['Coupon'] as Model<CouponAttrs> | undefined) ??
  mongoose.model<CouponAttrs>('Coupon', CouponSchema, 'coupons');
