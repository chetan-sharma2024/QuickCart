import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  PAYMENT_METHODS,
  REFUND_REQUEST_MAX_EVIDENCE_IMAGES,
  REFUND_REQUEST_REASONS,
  REFUND_REQUEST_STATUSES,
  type PaymentMethod,
  type RefundRequestReason,
  type RefundRequestStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

const HTTPS_URL_REGEX = /^https:\/\/[^\s/$.?#].[^\s]*$/i;

export interface RefundRequestItemRecord {
  productId: Types.ObjectId;
  title: string;
  quantity: number;
  priceSnapshotMinor: number;
  lineTotalMinor: number;
}

export interface RefundEvidenceImageRecord {
  imageUrl: string;
  imagePublicId: string;
}

export interface RefundRequestAttrs {
  orderId: Types.ObjectId;
  orderNumber: string;
  userId: Types.ObjectId;
  customerName: string;
  customerEmail: string | null;
  paymentMethod: PaymentMethod;
  isFullOrder: boolean;
  items: RefundRequestItemRecord[];
  reason: RefundRequestReason;
  note: string;
  evidenceImages: RefundEvidenceImageRecord[];
  currency: string;
  orderTotalMinor: number;
  requestedAmountMinor: number;
  approvedAmountMinor: number | null;
  status: RefundRequestStatus;
  adminNote: string | null;
  reviewedBy: Types.ObjectId | null;
  reviewedAt: Date | null;
  refundedAt: Date | null;
  ledgerEntryId: Types.ObjectId | null;
  paymentRefundRef: string | null;
  stripeRefundAttempted: boolean;
  stripeRefundError: string | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type RefundRequestDocument = HydratedDocument<RefundRequestAttrs>;

const RefundRequestItemSubSchema = new Schema<RefundRequestItemRecord>(
  {
    productId: { type: Schema.Types.ObjectId, required: true },
    title: { type: String, required: true, trim: true, minlength: 1, maxlength: 200 },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      max: 99,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v >= 1,
        message: 'quantity must be a positive safe integer',
      },
    },
    priceSnapshotMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v >= 0,
        message: 'priceSnapshotMinor must be a non-negative safe integer',
      },
    },
    lineTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v >= 0,
        message: 'lineTotalMinor must be a non-negative safe integer',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const RefundEvidenceImageSubSchema = new Schema<RefundEvidenceImageRecord>(
  {
    imageUrl: {
      type: String,
      required: true,
      trim: true,
      minlength: 12,
      maxlength: 1024,
      match: HTTPS_URL_REGEX,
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

export const RefundRequestSchema = new Schema<RefundRequestAttrs>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true, trim: true, minlength: 4, maxlength: 32 },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    customerName: { type: String, required: true, trim: true, minlength: 1, maxlength: 160 },
    customerEmail: { type: String, trim: true, maxlength: 200, default: null },
    paymentMethod: { type: String, required: true, enum: PAYMENT_METHODS },
    isFullOrder: { type: Boolean, required: true, default: false },
    items: { type: [RefundRequestItemSubSchema], required: true, default: [] },
    reason: { type: String, required: true, enum: REFUND_REQUEST_REASONS },
    note: { type: String, required: true, trim: true, minlength: 10, maxlength: 1000 },
    evidenceImages: {
      type: [RefundEvidenceImageSubSchema],
      required: true,
      default: [],
      validate: {
        validator: (v: RefundEvidenceImageRecord[]) =>
          Array.isArray(v) && v.length <= REFUND_REQUEST_MAX_EVIDENCE_IMAGES,
        message: `At most ${REFUND_REQUEST_MAX_EVIDENCE_IMAGES} evidence images are allowed`,
      },
    },
    currency: { type: String, required: true, trim: true, match: /^[A-Z]{3}$/ },
    orderTotalMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v >= 0,
        message: 'orderTotalMinor must be a non-negative safe integer',
      },
    },
    requestedAmountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (v: number) => Number.isSafeInteger(v) && v >= 1,
        message: 'requestedAmountMinor must be a positive safe integer',
      },
    },
    approvedAmountMinor: {
      type: Number,
      default: null,
      min: 1,
      validate: {
        validator: (v: number | null) => v === null || (Number.isSafeInteger(v) && v >= 1),
        message: 'approvedAmountMinor must be null or a positive safe integer',
      },
    },
    status: {
      type: String,
      required: true,
      enum: REFUND_REQUEST_STATUSES,
      default: 'PENDING',
    },
    adminNote: { type: String, trim: true, maxlength: 1000, default: null },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
    ledgerEntryId: { type: Schema.Types.ObjectId, ref: 'Refund', default: null },
    paymentRefundRef: { type: String, trim: true, maxlength: 160, default: null },
    stripeRefundAttempted: { type: Boolean, required: true, default: false },
    stripeRefundError: { type: String, trim: true, maxlength: 300, default: null },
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
    collection: 'refundrequests',
  },
);

// Guarantees at DB level that an order cannot have two simultaneous open refund requests.
RefundRequestSchema.index(
  { orderId: 1 },
  {
    name: 'refundrequests_order_active_uq',
    unique: true,
    partialFilterExpression: { status: { $in: ['PENDING', 'APPROVED'] } },
  },
);
RefundRequestSchema.index(
  { orderId: 1, createdAt: -1, _id: -1 },
  { name: 'refundrequests_order_created_idx' },
);
RefundRequestSchema.index(
  { userId: 1, createdAt: -1, _id: -1 },
  { name: 'refundrequests_user_created_idx' },
);
RefundRequestSchema.index(
  { status: 1, createdAt: -1, _id: -1 },
  { name: 'refundrequests_status_created_idx' },
);

export const RefundRequestModel: Model<RefundRequestAttrs> =
  (mongoose.models['RefundRequest'] as Model<RefundRequestAttrs> | undefined) ??
  mongoose.model<RefundRequestAttrs>('RefundRequest', RefundRequestSchema, 'refundrequests');
