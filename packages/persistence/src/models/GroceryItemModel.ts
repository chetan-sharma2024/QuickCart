import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  OFFER_DISCOUNT_TYPES,
  normalizeSku,
  type OfferDiscountType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

const HTTPS_URL_REGEX = /^https:\/\/[^\s/$.?#].[^\s]*$/i;

export interface GroceryItemOfferRecord {
  isActive: boolean;
  discountType: OfferDiscountType;
  discountValue: number;
  salePriceMinor?: number | null;
  label?: string | null;
  startDate?: Date | null;
  endDate?: Date | null;
}

export interface GroceryItemAttrs {
  sku: string;
  normalizedSku: string;
  name: string;
  description?: string;
  categoryId: Types.ObjectId;
  unit: string;
  priceMinor: number;
  offer?: GroceryItemOfferRecord | null;
  onHand: number;
  reserved: number;
  lowStockThreshold: number;
  isActive: boolean;
  isSellable: boolean;
  imageUrl: string;
  imagePublicId: string;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  archivedAt: Date | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type GroceryItemDocument = HydratedDocument<GroceryItemAttrs>;

const GroceryItemOfferSubSchema = new Schema<GroceryItemOfferRecord>(
  {
    isActive: { type: Boolean, required: true, default: false },
    discountType: { type: String, required: true, enum: OFFER_DISCOUNT_TYPES, default: 'PERCENTAGE' },
    discountValue: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'offer.discountValue must be a non-negative safe integer',
      },
    },
    salePriceMinor: {
      type: Number,
      default: null,
      min: 1,
      validate: {
        validator: (value: number | null | undefined) =>
          value === null || value === undefined || (Number.isSafeInteger(value) && value > 0),
        message: 'offer.salePriceMinor must be a positive safe integer',
      },
    },
    label: { type: String, trim: true, maxlength: 60, default: null },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const GroceryItemSchema = new Schema<GroceryItemAttrs>(
  {
    sku: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    normalizedSku: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 1,
      maxlength: 64,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    categoryId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    unit: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 30,
    },
    priceMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value > 0,
        message: 'priceMinor must be a positive safe integer',
      },
    },
    offer: {
      type: GroceryItemOfferSubSchema,
      default: null,
    },
    onHand: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'onHand must be a non-negative safe integer',
      },
    },
    reserved: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'reserved must be a non-negative safe integer',
      },
    },
    lowStockThreshold: {
      type: Number,
      required: true,
      default: 5,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'lowStockThreshold must be a non-negative safe integer',
      },
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    isSellable: {
      type: Boolean,
      required: true,
      default: true,
    },
    imageUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1024,
      validate: {
        validator: (value: string) => HTTPS_URL_REGEX.test(value),
        message: 'imageUrl must be a validated HTTPS URL',
      },
    },
    imagePublicId: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 256,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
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
    collection: 'groceryitems',
  },
);

GroceryItemSchema.pre('validate', function () {
  if (this.sku) {
    const expectedNormalized = normalizeSku(this.sku);
    if (!this.normalizedSku) {
      this.normalizedSku = expectedNormalized;
    } else if (this.normalizedSku !== expectedNormalized) {
      this.invalidate('normalizedSku', 'normalizedSku must match canonical SKU');
    }
  }

  if (this.reserved > this.onHand) {
    this.invalidate('reserved', 'reserved quantity cannot exceed onHand stock');
  }

  if (!this.isActive && this.archivedAt === null) {
    this.invalidate('archivedAt', 'archivedAt is required when product is archived');
  }
});

GroceryItemSchema.index(
  { normalizedSku: 1 },
  { name: 'groceryitems_normalizedSku_uq', unique: true },
);
GroceryItemSchema.index(
  { isActive: 1, isSellable: 1, categoryId: 1, createdAt: -1, _id: -1 },
  { name: 'groceryitems_browse_cat_created_idx' },
);
GroceryItemSchema.index(
  { isActive: 1, isSellable: 1, createdAt: -1, _id: -1 },
  { name: 'groceryitems_browse_created_idx' },
);
GroceryItemSchema.index(
  { isActive: 1, isSellable: 1, name: 1, _id: 1 },
  { name: 'groceryitems_browse_name_idx' },
);
GroceryItemSchema.index(
  { isActive: 1, isSellable: 1, priceMinor: 1, _id: 1 },
  { name: 'groceryitems_browse_price_idx' },
);
GroceryItemSchema.index({ createdAt: -1, _id: -1 }, { name: 'groceryitems_admin_created_idx' });
GroceryItemSchema.index(
  { categoryId: 1, isActive: 1 },
  { name: 'groceryitems_category_active_idx' },
);
GroceryItemSchema.index({ onHand: 1, _id: 1 }, { name: 'groceryitems_onHand_id_idx' });
GroceryItemSchema.index(
  { isActive: 1, onHand: 1, _id: 1 },
  { name: 'groceryitems_active_onHand_idx' },
);
GroceryItemSchema.index(
  { name: 'text', description: 'text' },
  { name: 'groceryitems_text_search_idx' },
);

export const GroceryItemModel: Model<GroceryItemAttrs> =
  (mongoose.models['GroceryItem'] as Model<GroceryItemAttrs> | undefined) ??
  mongoose.model<GroceryItemAttrs>('GroceryItem', GroceryItemSchema, 'groceryitems');
