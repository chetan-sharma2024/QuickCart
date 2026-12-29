import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  ATTEMPT_STATUSES,
  PAYMENT_METHODS,
  type AttemptStatus,
  type PaymentMethod,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

const HTTPS_URL_REGEX = /^https:\/\/[^\s/$.?#].[^\s]*$/i;

export interface PaymentAttemptAttrs {
  orderId: Types.ObjectId;
  customerId: Types.ObjectId;
  attemptNumber?: number;
  isPrimary?: boolean;
  provider: PaymentMethod;
  method: PaymentMethod;
  status: AttemptStatus;
  amountMinor: number;
  settledAmountMinor?: number | null;
  currency: string;
  idempotencyKey: string;
  retryRequestHash?: string | null;
  providerIdempotencyKey?: string | null;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  stripeChargeId?: string | null;
  checkoutUrl: string | null;
  providerReference?: string;
  expiresAt: Date | null;
  sessionExpiresAt?: Date | null;
  settledAt: Date | null;
  paidAt?: Date | null;
  failedAt?: Date | null;
  expiredAt?: Date | null;
  supersededAt?: Date | null;
  failureCode?: string | null;
  failureReason?: string | null;
  collectedBy?: Types.ObjectId | null;
  collectionConfirmedAt?: Date | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PaymentAttemptDocument = HydratedDocument<PaymentAttemptAttrs>;

export const PaymentAttemptSchema = new Schema<PaymentAttemptAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    attemptNumber: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'attemptNumber must be a positive safe integer',
      },
    },
    isPrimary: {
      type: Boolean,
      required: true,
      default: false,
    },
    provider: {
      type: String,
      required: true,
      enum: PAYMENT_METHODS,
    },
    method: {
      type: String,
      required: true,
      enum: PAYMENT_METHODS,
    },
    status: {
      type: String,
      required: true,
      enum: ATTEMPT_STATUSES,
      default: 'Pending',
    },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value > 0,
        message: 'amountMinor must be a positive safe integer',
      },
    },
    settledAmountMinor: {
      type: Number,
      default: null,
      validate: {
        validator: (value: number | null) =>
          value === null || (Number.isSafeInteger(value) && value > 0),
        message: 'settledAmountMinor must be null or a positive safe integer',
      },
    },
    currency: {
      type: String,
      required: true,
      trim: true,
      match: /^[A-Z]{3}$/,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 16,
      maxlength: 128,
    },
    retryRequestHash: {
      type: String,
      trim: true,
      default: null,
      match: [/^[0-9a-f]{64}$/, 'retryRequestHash must be a 64-character SHA-256 hex digest'],
    },
    providerIdempotencyKey: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    stripeSessionId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    stripePaymentIntentId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    stripeChargeId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    checkoutUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
      default: null,
      validate: {
        validator: (value: string | null) => value === null || HTTPS_URL_REGEX.test(value),
        message: 'checkoutUrl must be null or a validated HTTPS URL',
      },
    },
    providerReference: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
    sessionExpiresAt: {
      type: Date,
      default: null,
    },
    settledAt: {
      type: Date,
      default: null,
    },
    paidAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    expiredAt: {
      type: Date,
      default: null,
    },
    supersededAt: {
      type: Date,
      default: null,
    },
    failureCode: {
      type: String,
      trim: true,
      maxlength: 64,
      default: null,
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    collectedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    collectionConfirmedAt: {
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
    collection: 'paymentattempts',
  },
);

PaymentAttemptSchema.index(
  { orderId: 1, idempotencyKey: 1 },
  { name: 'paymentattempts_order_idempotency_uq', unique: true },
);
PaymentAttemptSchema.index(
  { orderId: 1, createdAt: -1 },
  { name: 'paymentattempts_order_created_idx' },
);
PaymentAttemptSchema.index(
  { status: 1, createdAt: -1 },
  { name: 'paymentattempts_status_created_idx' },
);
PaymentAttemptSchema.index(
  { orderId: 1, attemptNumber: 1 },
  {
    name: 'paymentattempts_order_attemptNumber_uq',
    unique: true,
    partialFilterExpression: { attemptNumber: { $type: 'number' } },
  },
);
PaymentAttemptSchema.index(
  { orderId: 1, isPrimary: 1 },
  {
    name: 'paymentattempts_order_primary_uq',
    unique: true,
    partialFilterExpression: { isPrimary: true },
  },
);
PaymentAttemptSchema.index(
  { providerIdempotencyKey: 1 },
  {
    name: 'paymentattempts_providerIdempotencyKey_uq',
    unique: true,
    partialFilterExpression: { providerIdempotencyKey: { $type: 'string' } },
  },
);
PaymentAttemptSchema.index(
  { stripeSessionId: 1 },
  {
    name: 'paymentattempts_stripeSessionId_uq',
    unique: true,
    partialFilterExpression: { stripeSessionId: { $type: 'string' } },
  },
);
PaymentAttemptSchema.index(
  { stripePaymentIntentId: 1 },
  {
    name: 'paymentattempts_stripePaymentIntentId_uq',
    unique: true,
    partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } },
  },
);
PaymentAttemptSchema.index(
  { stripeChargeId: 1 },
  {
    name: 'paymentattempts_stripeChargeId_uq',
    unique: true,
    partialFilterExpression: { stripeChargeId: { $type: 'string' } },
  },
);
PaymentAttemptSchema.index(
  { method: 1, createdAt: -1, _id: -1 },
  { name: 'paymentattempts_method_created_idx' },
);
PaymentAttemptSchema.index(
  { method: 1, status: 1, paidAt: 1 },
  { name: 'paymentattempts_method_status_paidAt_idx' },
);
PaymentAttemptSchema.index(
  { method: 1, status: 1, collectionConfirmedAt: 1 },
  { name: 'paymentattempts_method_status_collectedAt_idx' },
);

export const PaymentAttemptModel: Model<PaymentAttemptAttrs> =
  (mongoose.models['PaymentAttempt'] as Model<PaymentAttemptAttrs> | undefined) ??
  mongoose.model<PaymentAttemptAttrs>('PaymentAttempt', PaymentAttemptSchema, 'paymentattempts');
