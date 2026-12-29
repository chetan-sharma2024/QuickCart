import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  ASSIGNMENT_STATUSES,
  CUSTODY_STATUSES,
  FAILURE_REASON_TYPES,
  type AdminResolveFailureDecision,
  type AssignmentStatus,
  type CustodyStatus,
  type FailureReasonType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface AssignmentReturnResolutionItemRecord {
  productId: Types.ObjectId;
  returnedSellableQty: number;
  damagedQty: number;
  missingQty: number;
}

export interface AssignmentReturnResolutionRecord {
  decision: AdminResolveFailureDecision;
  items: AssignmentReturnResolutionItemRecord[];
  reason: string;
  resolvedBy: Types.ObjectId;
  resolvedAt: Date;
}

export interface AssignmentLatestLocationRecord {
  type: 'Point';
  coordinates: [number, number];
  accuracyMeters: number;
  capturedAt: Date;
  acceptedAt: Date;
  recordedAt?: Date;
  sequence: number;
  streamEpoch: string;
}

export interface DeliveryAssignmentAttrs {
  orderId: Types.ObjectId;
  attemptNumber: number;
  status: AssignmentStatus;
  isActive: boolean;
  assignedTo: Types.ObjectId | null;
  dispatchedBy: Types.ObjectId;
  payoutMinor: number;
  currency: string;
  broadcastedAt: Date | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  pickedUpAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  expiredAt: Date | null;
  cancelledAt: Date | null;
  failedAt: Date | null;
  cancelledBy?: Types.ObjectId | null;
  failureReasonType?: FailureReasonType | null;
  failureReason?: string;
  cancellationReason?: string;
  custodyStatus: CustodyStatus;
  custodyResolvedAt?: Date | null;
  custodyResolvedBy?: Types.ObjectId | null;
  returnResolution?: AssignmentReturnResolutionRecord;
  latestLocation?: AssignmentLatestLocationRecord | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type DeliveryAssignmentDocument = HydratedDocument<DeliveryAssignmentAttrs>;

const ReturnResolutionItemSubSchema = new Schema<AssignmentReturnResolutionItemRecord>(
  {
    productId: { type: Schema.Types.ObjectId, required: true },
    returnedSellableQty: { type: Number, required: true, min: 0 },
    damagedQty: { type: Number, required: true, min: 0 },
    missingQty: { type: Number, required: true, min: 0 },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const ReturnResolutionSubSchema = new Schema<AssignmentReturnResolutionRecord>(
  {
    decision: { type: String, required: true, enum: ['Retry', 'Cancel'] },
    items: {
      type: [ReturnResolutionItemSubSchema],
      required: true,
      validate: {
        validator: (value: AssignmentReturnResolutionItemRecord[]) =>
          Array.isArray(value) && value.length >= 1,
        message: 'returnResolution must include at least one reconciled item',
      },
    },
    reason: { type: String, required: true, trim: true, minlength: 3, maxlength: 300 },
    resolvedBy: { type: Schema.Types.ObjectId, required: true },
    resolvedAt: { type: Date, required: true },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const LatestLocationSubSchema = new Schema<AssignmentLatestLocationRecord>(
  {
    type: { type: String, enum: ['Point'], required: true },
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
          coords[1]! <= 90,
        message: 'latestLocation must contain valid GeoJSON [lng, lat] coordinates',
      },
    },
    accuracyMeters: { type: Number, required: true, min: 0, max: 5000 },
    capturedAt: { type: Date, required: true },
    acceptedAt: { type: Date, required: true },
    recordedAt: { type: Date, required: false },
    sequence: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'sequence must be a positive safe integer',
      },
    },
    streamEpoch: { type: String, required: true, trim: true, minlength: 8, maxlength: 128 },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const DeliveryAssignmentSchema = new Schema<DeliveryAssignmentAttrs>(
  {
    orderId: { type: Schema.Types.ObjectId, required: true },
    attemptNumber: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'attemptNumber must be a positive safe integer',
      },
    },
    status: {
      type: String,
      required: true,
      enum: ASSIGNMENT_STATUSES,
      default: 'Open',
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    assignedTo: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    dispatchedBy: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    payoutMinor: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'payoutMinor must be a non-negative safe integer',
      },
    },
    currency: {
      type: String,
      required: true,
      trim: true,
      match: /^[A-Z]{3}$/,
    },
    broadcastedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    expiredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    cancelledBy: { type: Schema.Types.ObjectId, default: null },
    failureReasonType: { type: String, enum: FAILURE_REASON_TYPES, required: false, default: null },
    failureReason: { type: String, required: false, trim: true, maxlength: 500 },
    cancellationReason: { type: String, required: false, trim: true, maxlength: 500 },
    custodyStatus: {
      type: String,
      required: true,
      enum: CUSTODY_STATUSES,
      default: 'None',
    },
    custodyResolvedAt: { type: Date, default: null },
    custodyResolvedBy: { type: Schema.Types.ObjectId, default: null },
    returnResolution: { type: ReturnResolutionSubSchema, required: false },
    latestLocation: { type: LatestLocationSubSchema, required: false, default: null },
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
    collection: 'deliveryassignments',
  },
);

DeliveryAssignmentSchema.pre('validate', function () {
  const expectedActive = this.status === 'Open' || this.status === 'Assigned';
  if (this.isActive !== expectedActive) {
    this.invalidate(
      'isActive',
      `isActive must be ${String(expectedActive)} when status is "${this.status}"`,
    );
  }

  if (this.status === 'Open' && (this.assignedTo !== null || this.acceptedAt !== null)) {
    this.invalidate('assignedTo', 'Open assignment cannot have assignedTo or acceptedAt set');
  }

  if (this.status === 'Assigned' && (this.assignedTo === null || this.acceptedAt === null)) {
    this.invalidate('assignedTo', 'Assigned assignment requires assignedTo and acceptedAt');
  }

  if (this.status === 'Cancelled' && this.cancelledAt === null) {
    this.invalidate('cancelledAt', 'Cancelled assignment requires cancelledAt');
  }

  if (this.status === 'Expired' && this.expiredAt === null) {
    this.invalidate('expiredAt', 'Expired assignment requires expiredAt');
  }

  if (this.status === 'Failed' && this.failedAt === null) {
    this.invalidate('failedAt', 'Failed assignment requires failedAt');
  }

  if (this.status === 'Completed' && this.completedAt === null) {
    this.invalidate('completedAt', 'Completed assignment requires completedAt');
  }
});

DeliveryAssignmentSchema.index(
  { orderId: 1, attemptNumber: 1 },
  { name: 'deliveryassignments_order_attempt_uq', unique: true },
);
DeliveryAssignmentSchema.index(
  { orderId: 1, isActive: 1 },
  {
    name: 'deliveryassignments_order_active_uq',
    unique: true,
    partialFilterExpression: { isActive: true },
  },
);
DeliveryAssignmentSchema.index(
  { status: 1, expiresAt: 1, _id: 1 },
  { name: 'deliveryassignments_status_expiresAt_idx' },
);
DeliveryAssignmentSchema.index(
  { assignedTo: 1, status: 1, completedAt: -1 },
  { name: 'deliveryassignments_assignedTo_status_completed_idx' },
);
DeliveryAssignmentSchema.index(
  { assignedTo: 1, createdAt: -1 },
  { name: 'deliveryassignments_assignedTo_created_idx' },
);
DeliveryAssignmentSchema.index(
  { custodyStatus: 1, status: 1, failedAt: -1 },
  { name: 'deliveryassignments_custody_status_failedAt_idx' },
);
DeliveryAssignmentSchema.index(
  { status: 1, completedAt: 1, _id: 1 },
  { name: 'deliveryassignments_status_completedAt_idx' },
);

export const DeliveryAssignmentModel: Model<DeliveryAssignmentAttrs> =
  (mongoose.models['DeliveryAssignment'] as Model<DeliveryAssignmentAttrs> | undefined) ??
  mongoose.model<DeliveryAssignmentAttrs>(
    'DeliveryAssignment',
    DeliveryAssignmentSchema,
    'deliveryassignments',
  );
