import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { OFFER_DISCOUNT_TYPES, type OfferDiscountType } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface GlobalCampaignAttrs {
  name: string;
  description?: string | null;
  bannerText?: string | null;
  discountType: OfferDiscountType;
  discountValue: number;
  maxDiscountAmountMinor?: number | null;
  startDate: Date;
  endDate: Date;
  isActive: boolean;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type GlobalCampaignDocument = HydratedDocument<GlobalCampaignAttrs>;

export const GlobalCampaignSchema = new Schema<GlobalCampaignAttrs>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 400, default: null },
    bannerText: { type: String, trim: true, maxlength: 200, default: null },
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
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    isActive: { type: Boolean, required: true, default: false },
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
    collection: 'globalcampaigns',
  },
);

GlobalCampaignSchema.pre('validate', function () {
  if (this.startDate && this.endDate && this.endDate.getTime() <= this.startDate.getTime()) {
    this.invalidate('endDate', 'Campaign endDate must be after startDate');
  }
  if (this.discountType === 'PERCENTAGE' && this.discountValue > 95) {
    this.invalidate('discountValue', 'Percentage campaign discount cannot exceed 95%');
  }
});

GlobalCampaignSchema.index(
  { isActive: 1, startDate: 1, endDate: 1 },
  { name: 'globalcampaigns_active_window_idx' },
);
GlobalCampaignSchema.index({ createdAt: -1, _id: -1 }, { name: 'globalcampaigns_created_idx' });

export const GlobalCampaignModel: Model<GlobalCampaignAttrs> =
  (mongoose.models['GlobalCampaign'] as Model<GlobalCampaignAttrs> | undefined) ??
  mongoose.model<GlobalCampaignAttrs>(
    'GlobalCampaign',
    GlobalCampaignSchema,
    'globalcampaigns',
  );
