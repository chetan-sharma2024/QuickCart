import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  REFUND_REASON_TYPES,
  REFUND_STATUSES,
  type RefundReasonType,
  type RefundStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface PriorRefundOperationRecord {
  providerOperationVersion: number;
  providerIdempotencyKey: string;
  stripeRefundId: string | null;
  failureCode: string | null;
  failureReason: string | null;
  failedAt: Date;
  initiatedBy: Types.ObjectId | null;
}

export interface RefundAttrs {
  orderId: Types.ObjectId;
  paymentAttemptId: Types.ObjectId;
  customerId: Types.ObjectId;
  provider: 'stripe';
  reasonType: RefundReasonType;
  reason: string | null;
  status: RefundStatus;
  amountMinor: number;
  currency: string;
  stripeRefundId: string | null;
  providerOperationVersion: number;
  providerIdempotencyKey: string;
  priorProviderOperations: PriorRefundOperationRecord[];
  failureCode: string | null;
  failureReason: string | null;
  refundedAt: Date | null;
  failedAt: Date | null;
  initiatedBy: Types.ObjectId | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type RefundDocument = HydratedDocument<RefundAttrs>;

const PriorRefundOperationSubSchema = new Schema<PriorRefundOperationRecord>(
  {
    providerOperationVersion: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'providerOperationVersion must be a positive safe integer',
      },
    },
    providerIdempotencyKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 160,
    },
    stripeRefundId: {
      type: String,
      trim: true,
      maxlength: 160,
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
    failedAt: {
      type: Date,
      required: true,
    },
    initiatedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const RefundSchema = new Schema<RefundAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    paymentAttemptId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    provider: {
      type: String,
      required: true,
      enum: ['stripe'],
      default: 'stripe',
    },
    reasonType: {
      type: String,
      required: true,
      enum: REFUND_REASON_TYPES,
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
    status: {
      type: String,
      required: true,
      enum: REFUND_STATUSES,
      default: 'RefundPending',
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
    currency: {
      type: String,
      required: true,
      trim: true,
      match: /^[A-Z]{3}$/,
    },
    stripeRefundId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    providerOperationVersion: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'providerOperationVersion must be a positive safe integer',
      },
    },
    providerIdempotencyKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 160,
    },
    priorProviderOperations: {
      type: [PriorRefundOperationSubSchema],
      required: true,
      default: [],
      validate: {
        validator: (value: PriorRefundOperationRecord[]) =>
          Array.isArray(value) && value.length <= 25,
        message: 'priorProviderOperations must not exceed 25 archived operations',
      },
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
    refundedAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    initiatedBy: {
      type: Schema.Types.ObjectId,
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
    collection: 'refunds',
  },
);

RefundSchema.index({ paymentAttemptId: 1 }, { name: 'refunds_paymentAttemptId_uq', unique: true });
RefundSchema.index(
  { providerIdempotencyKey: 1 },
  { name: 'refunds_providerIdempotencyKey_uq', unique: true },
);
RefundSchema.index(
  { stripeRefundId: 1 },
  {
    name: 'refunds_stripeRefundId_uq',
    unique: true,
    partialFilterExpression: { stripeRefundId: { $type: 'string' } },
  },
);
RefundSchema.index({ orderId: 1, createdAt: -1, _id: -1 }, { name: 'refunds_order_created_idx' });
RefundSchema.index({ status: 1, createdAt: -1, _id: -1 }, { name: 'refunds_status_created_idx' });
RefundSchema.index(
  { reasonType: 1, createdAt: -1, _id: -1 },
  { name: 'refunds_reasonType_created_idx' },
);
RefundSchema.index({ status: 1, refundedAt: 1 }, { name: 'refunds_status_refundedAt_idx' });

export const RefundModel: Model<RefundAttrs> =
  (mongoose.models['Refund'] as Model<RefundAttrs> | undefined) ??
  mongoose.model<RefundAttrs>('Refund', RefundSchema, 'refunds');
