import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

const HTTPS_URL_REGEX = /^https:\/\/[^\s/$.?#].[^\s]*$/i;

export interface OrderDeliveryAddressRecord {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  postalCode: string;
  deliveryInstructions?: string;
}

export interface OrderGeoPointRecord {
  type: 'Point';
  coordinates: [number, number];
}

export interface OrderServiceabilityRecord {
  distanceMeters: number;
  radiusMeters: number;
}

export interface OrderItemSnapshotRecord {
  productId: Types.ObjectId;
  sku: string;
  name: string;
  unit: string;
  unitPriceMinor: number;
  originalUnitPriceMinor?: number | null;
  productDiscountMinor?: number | null;
  discountBadge?: string | null;
  quantity: number;
  lineTotalMinor: number;
  imageUrl: string;
  imagePublicId: string;
}

export interface OrderPricingRecord {
  subtotalMinor: number;
  originalSubtotalMinor?: number | null;
  productDiscountMinor?: number | null;
  globalOfferId?: string | null;
  globalOfferName?: string | null;
  globalDiscountMinor?: number | null;
  couponId?: string | null;
  couponCode?: string | null;
  couponDiscountMinor?: number | null;
  totalDiscountMinor?: number | null;
  deliveryFeeMinor: number;
  taxMinor: number;
  totalMinor: number;
  minimumSubtotalMinor: number;
  freeDeliveryThresholdMinor: number;
  qualifiesForFreeDelivery: boolean;
  taxPolicyVersion: string | null;
}

export interface OrderAttrs {
  orderNumber: string;
  customerId: Types.ObjectId;
  idempotencyKey: string;
  payloadHash: string;
  quoteFingerprint: string;
  settingsVersion: number;
  customerName: string;
  contactPhone: string;
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  currency: string;
  timeZone: string;
  deliveryAddress: OrderDeliveryAddressRecord;
  deliveryLocation: OrderGeoPointRecord;
  serviceability: OrderServiceabilityRecord;
  items: OrderItemSnapshotRecord[];
  pricing: OrderPricingRecord;
  reservationId: Types.ObjectId;
  reservationExpiresAt: Date;
  paymentAttemptId: Types.ObjectId;
  primaryPaymentAttemptId?: Types.ObjectId | null;
  currentAssignmentId?: Types.ObjectId | null;
  deliveryPartnerId?: Types.ObjectId | null;
  confirmedAt?: Date | null;
  preparingAt?: Date | null;
  readyForPickupAt?: Date | null;
  assignedAt?: Date | null;
  pickedUpAt?: Date | null;
  outForDeliveryAt?: Date | null;
  deliveredAt?: Date | null;
  courierPayoutMinor: number;
  cancellationReason: string | null;
  cancelledAt: Date | null;
  cancelledBy?: Types.ObjectId | null;
  placedAt: Date;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type OrderDocument = HydratedDocument<OrderAttrs>;

const OrderDeliveryAddressSubSchema = new Schema<OrderDeliveryAddressRecord>(
  {
    line1: { type: String, required: true, trim: true, minlength: 3, maxlength: 160 },
    line2: { type: String, required: false, trim: true, maxlength: 160 },
    landmark: { type: String, required: false, trim: true, maxlength: 120 },
    city: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    state: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    postalCode: { type: String, required: true, trim: true, minlength: 3, maxlength: 20 },
    deliveryInstructions: { type: String, required: false, trim: true, maxlength: 300 },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const OrderGeoPointSubSchema = new Schema<OrderGeoPointRecord>(
  {
    type: {
      type: String,
      enum: ['Point'],
      required: true,
    },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (coords: number[]) =>
          Array.isArray(coords) &&
          coords.length === 2 &&
          Number.isFinite(coords[0]) &&
          Number.isFinite(coords[1]) &&
          coords[0]! >= -180 &&
          coords[0]! <= 180 &&
          coords[1]! >= -90 &&
          coords[1]! <= 90 &&
          !(coords[0] === 0 && coords[1] === 0),
        message: 'deliveryLocation must be valid non-zero GeoJSON [lng, lat] coordinates',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const OrderServiceabilitySubSchema = new Schema<OrderServiceabilityRecord>(
  {
    distanceMeters: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'distanceMeters must be a non-negative safe integer',
      },
    },
    radiusMeters: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: 'radiusMeters must be a positive safe integer',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const OrderItemSnapshotSubSchema = new Schema<OrderItemSnapshotRecord>(
  {
    productId: { type: Schema.Types.ObjectId, required: true },
    sku: { type: String, required: true, trim: true, minlength: 1, maxlength: 64 },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    unit: { type: String, required: true, trim: true, minlength: 1, maxlength: 30 },
    unitPriceMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value > 0,
        message: 'unitPriceMinor must be a positive safe integer',
      },
    },
    originalUnitPriceMinor: { type: Number, default: null, min: 1 },
    productDiscountMinor: { type: Number, default: 0, min: 0 },
    discountBadge: { type: String, trim: true, maxlength: 60, default: null },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'quantity must be a positive safe integer',
      },
    },
    lineTotalMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value > 0,
        message: 'lineTotalMinor must be a positive safe integer',
      },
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
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const OrderPricingSubSchema = new Schema<OrderPricingRecord>(
  {
    subtotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'subtotalMinor must be a safe integer',
      },
    },
    originalSubtotalMinor: { type: Number, default: null, min: 0 },
    productDiscountMinor: { type: Number, default: 0, min: 0 },
    globalOfferId: { type: String, trim: true, maxlength: 64, default: null },
    globalOfferName: { type: String, trim: true, maxlength: 120, default: null },
    globalDiscountMinor: { type: Number, default: 0, min: 0 },
    couponId: { type: String, trim: true, maxlength: 64, default: null },
    couponCode: { type: String, trim: true, maxlength: 32, default: null },
    couponDiscountMinor: { type: Number, default: 0, min: 0 },
    totalDiscountMinor: { type: Number, default: 0, min: 0 },
    deliveryFeeMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'deliveryFeeMinor must be a safe integer',
      },
    },
    taxMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isSafeInteger, message: 'taxMinor must be a safe integer' },
    },
    totalMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value > 0,
        message: 'totalMinor must be a positive safe integer',
      },
    },
    minimumSubtotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'minimumSubtotalMinor must be a safe integer',
      },
    },
    freeDeliveryThresholdMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'freeDeliveryThresholdMinor must be a safe integer',
      },
    },
    qualifiesForFreeDelivery: { type: Boolean, required: true },
    taxPolicyVersion: { type: String, trim: true, maxlength: 64, default: null },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const OrderSchema = new Schema<OrderAttrs>(
  {
    orderNumber: { type: String, required: true, trim: true, minlength: 4, maxlength: 32 },
    customerId: { type: Schema.Types.ObjectId, required: true },
    idempotencyKey: { type: String, required: true, trim: true, minlength: 16, maxlength: 128 },
    payloadHash: {
      type: String,
      required: true,
      trim: true,
      match: [/^[0-9a-f]{64}$/, 'payloadHash must be a 64-character SHA-256 hex digest'],
    },
    quoteFingerprint: {
      type: String,
      required: true,
      trim: true,
      match: [/^[0-9a-f]{64}$/, 'quoteFingerprint must be a 64-character SHA-256 hex digest'],
    },
    settingsVersion: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'settingsVersion must be a non-negative safe integer',
      },
    },
    customerName: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
    contactPhone: { type: String, required: true, trim: true, minlength: 8, maxlength: 20 },
    orderStatus: { type: String, required: true, enum: ORDER_STATUSES, default: 'Pending' },
    paymentMethod: { type: String, required: true, enum: PAYMENT_METHODS },
    paymentStatus: { type: String, required: true, enum: PAYMENT_STATUSES, default: 'Pending' },
    currency: { type: String, required: true, trim: true, match: /^[A-Z]{3}$/ },
    timeZone: { type: String, required: true, trim: true, minlength: 1, maxlength: 64 },
    deliveryAddress: { type: OrderDeliveryAddressSubSchema, required: true },
    deliveryLocation: { type: OrderGeoPointSubSchema, required: true },
    serviceability: { type: OrderServiceabilitySubSchema, required: true },
    items: {
      type: [OrderItemSnapshotSubSchema],
      required: true,
      validate: {
        validator: (value: OrderItemSnapshotRecord[]) => Array.isArray(value) && value.length >= 1,
        message: 'Order must contain at least one item snapshot',
      },
    },
    pricing: { type: OrderPricingSubSchema, required: true },
    reservationId: { type: Schema.Types.ObjectId, required: true },
    reservationExpiresAt: { type: Date, required: true },
    paymentAttemptId: { type: Schema.Types.ObjectId, required: true },
    primaryPaymentAttemptId: { type: Schema.Types.ObjectId, default: null },
    currentAssignmentId: { type: Schema.Types.ObjectId, default: null },
    deliveryPartnerId: { type: Schema.Types.ObjectId, default: null },
    confirmedAt: { type: Date, default: null },
    preparingAt: { type: Date, default: null },
    readyForPickupAt: { type: Date, default: null },
    assignedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    outForDeliveryAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    courierPayoutMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'courierPayoutMinor must be a non-negative safe integer',
      },
    },
    cancellationReason: { type: String, trim: true, maxlength: 300, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, default: null },
    placedAt: { type: Date, required: true, default: () => new Date() },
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
    collection: 'orders',
  },
);

OrderSchema.pre('validate', function () {
  if (this.pricing) {
    const expectedTotal =
      this.pricing.subtotalMinor + this.pricing.deliveryFeeMinor + this.pricing.taxMinor;
    if (this.pricing.totalMinor !== expectedTotal) {
      this.invalidate('pricing.totalMinor', 'totalMinor must equal subtotal + deliveryFee + tax');
    }
  }
});

OrderSchema.index({ orderNumber: 1 }, { name: 'orders_orderNumber_uq', unique: true });
OrderSchema.index(
  { customerId: 1, idempotencyKey: 1 },
  { name: 'orders_customer_idempotencyKey_uq', unique: true },
);
OrderSchema.index(
  { customerId: 1, createdAt: -1, _id: -1 },
  { name: 'orders_customer_created_id_idx' },
);
OrderSchema.index(
  { orderStatus: 1, createdAt: -1, _id: -1 },
  { name: 'orders_status_created_id_idx' },
);
OrderSchema.index(
  { customerId: 1, orderStatus: 1, createdAt: -1, _id: -1 },
  { name: 'orders_customer_status_created_idx' },
);
OrderSchema.index(
  { customerId: 1, paymentStatus: 1, createdAt: -1, _id: -1 },
  { name: 'orders_customer_payment_created_idx' },
);
OrderSchema.index({ createdAt: -1, _id: -1 }, { name: 'orders_created_id_idx' });
OrderSchema.index(
  { paymentStatus: 1, createdAt: -1, _id: -1 },
  { name: 'orders_paymentStatus_created_idx' },
);
OrderSchema.index(
  { deliveryPartnerId: 1, orderStatus: 1, createdAt: -1, _id: -1 },
  { name: 'orders_deliveryPartner_status_created_idx' },
);
OrderSchema.index({ orderStatus: 1, deliveredAt: 1 }, { name: 'orders_status_deliveredAt_idx' });

export const OrderModel: Model<OrderAttrs> =
  (mongoose.models['Order'] as Model<OrderAttrs> | undefined) ??
  mongoose.model<OrderAttrs>('Order', OrderSchema, 'orders');
