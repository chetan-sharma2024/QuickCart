import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  AGGREGATE_TYPES,
  JOB_STATUSES,
  OPERATION_JOB_PAYLOAD_SCHEMAS,
  OPERATION_JOB_TYPES,
  hasForbiddenOperatorKey,
  hasForbiddenSensitiveField,
  type AggregateType,
  type JobStatus,
  type OperationJobType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface OperationJobAttrs {
  jobType: OperationJobType;
  operationKey: string;
  aggregateType: AggregateType;
  aggregateId: Types.ObjectId;
  payload: Record<string, unknown>;
  status: JobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  processedAt: Date | null;
  lastErrorCode?: string;
  resolvedAt: Date | null;
  resolvedBy: Types.ObjectId | null;
  resolutionReason?: string;
  purgeAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type OperationJobDocument = HydratedDocument<OperationJobAttrs>;

export const OperationJobSchema = new Schema<OperationJobAttrs>(
  {
    jobType: {
      type: String,
      required: true,
      enum: OPERATION_JOB_TYPES,
    },
    operationKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 4,
      maxlength: 160,
    },
    aggregateType: {
      type: String,
      required: true,
      enum: AGGREGATE_TYPES,
    },
    aggregateId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
    },
    status: {
      type: String,
      required: true,
      enum: JOB_STATUSES,
      default: 'Pending',
    },
    attemptCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
      max: 50,
    },
    nextAttemptAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    leaseUntil: {
      type: Date,
      default: null,
    },
    leaseToken: {
      type: String,
      trim: true,
      default: null,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    lastErrorCode: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    resolvedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    resolutionReason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    purgeAt: {
      type: Date,
      default: null,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'operationjobs',
  },
);

OperationJobSchema.pre('validate', function () {
  if (hasForbiddenOperatorKey(this.payload) || hasForbiddenSensitiveField(this.payload)) {
    this.invalidate(
      'payload',
      'OperationJob payload contains forbidden operator or sensitive keys',
    );
    return;
  }

  const payloadSchema = OPERATION_JOB_PAYLOAD_SCHEMAS[this.jobType];
  if (!payloadSchema) {
    this.invalidate('jobType', `Unsupported jobType: ${String(this.jobType)}`);
    return;
  }

  const parsedPayload = payloadSchema.safeParse(this.payload);
  if (!parsedPayload.success) {
    const firstIssue = parsedPayload.error.issues[0];
    this.invalidate('payload', firstIssue?.message ?? 'Invalid OperationJob payload');
  }

  if (this.resolvedAt !== null && !this.resolutionReason) {
    this.invalidate('resolutionReason', 'resolutionReason is required when resolvedAt is set');
  }

  if (this.purgeAt !== null && this.status !== 'Completed' && this.status !== 'DeadLetter') {
    this.invalidate('purgeAt', 'Unresolved OperationJob records cannot set purgeAt');
  }
});

OperationJobSchema.index(
  { operationKey: 1 },
  { name: 'operationjobs_operationKey_uq', unique: true },
);
OperationJobSchema.index(
  { status: 1, nextAttemptAt: 1, _id: 1 },
  { name: 'operationjobs_status_nextAttempt_idx' },
);
OperationJobSchema.index(
  { status: 1, leaseUntil: 1 },
  { name: 'operationjobs_status_leaseUntil_idx' },
);
OperationJobSchema.index(
  { status: 1, updatedAt: -1, _id: -1 },
  { name: 'operationjobs_status_updatedAt_idx' },
);

export const OperationJobModel: Model<OperationJobAttrs> =
  (mongoose.models['OperationJob'] as Model<OperationJobAttrs> | undefined) ??
  mongoose.model<OperationJobAttrs>('OperationJob', OperationJobSchema, 'operationjobs');
