import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  AGGREGATE_TYPES,
  EVENT_AUDIENCE_KINDS,
  JOB_STATUSES,
  USER_ROLES,
  hasForbiddenOperatorKey,
  hasForbiddenSensitiveField,
  type AggregateType,
  type EventAudienceKind,
  type JobStatus,
  type UserRole,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface EventAudienceRecord {
  kind: EventAudienceKind;
  userIds?: Types.ObjectId[];
  assignmentId?: Types.ObjectId;
  role?: UserRole;
}

export interface EventOutboxAttrs {
  eventId: string;
  eventType: string;
  aggregateType: AggregateType;
  aggregateId: Types.ObjectId;
  aggregateVersion: number;
  audience: EventAudienceRecord;
  payload: Record<string, unknown>;
  status: JobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  processedAt: Date | null;
  lastErrorCode?: string;
  resolvedAt?: Date | null;
  resolvedBy?: Types.ObjectId | null;
  resolutionReason?: string;
  purgeAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type EventOutboxDocument = HydratedDocument<EventOutboxAttrs>;

const EventAudienceSubSchema = new Schema<EventAudienceRecord>(
  {
    kind: {
      type: String,
      required: true,
      enum: EVENT_AUDIENCE_KINDS,
    },
    userIds: {
      type: [Schema.Types.ObjectId],
      required: false,
      default: undefined,
    },
    assignmentId: {
      type: Schema.Types.ObjectId,
      required: false,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      required: false,
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const EventOutboxSchema = new Schema<EventOutboxAttrs>(
  {
    eventId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 128,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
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
    aggregateVersion: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'aggregateVersion must be a nonnegative safe integer',
      },
    },
    audience: {
      type: EventAudienceSubSchema,
      required: true,
    },
    payload: {
      type: Schema.Types.Mixed,
      required: true,
      validate: {
        validator: (value: unknown) =>
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value) &&
          !hasForbiddenOperatorKey(value) &&
          !hasForbiddenSensitiveField(value),
        message: 'Outbox payload must be a safe JSON object without sensitive or operator keys',
      },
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
    collection: 'eventoutboxes',
  },
);

EventOutboxSchema.pre('validate', function () {
  if (this.resolvedAt != null && !this.resolutionReason) {
    this.invalidate('resolutionReason', 'resolutionReason is required when resolvedAt is set');
  }
  if (this.purgeAt !== null && this.status !== 'Completed' && this.status !== 'DeadLetter') {
    this.invalidate('purgeAt', 'Unresolved outbox events cannot set purgeAt');
  }
});

EventOutboxSchema.index({ eventId: 1 }, { name: 'eventoutboxes_eventId_uq', unique: true });
EventOutboxSchema.index(
  { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 },
  { name: 'eventoutboxes_aggregate_version_idx' },
);
EventOutboxSchema.index(
  { status: 1, nextAttemptAt: 1, _id: 1 },
  { name: 'eventoutboxes_status_nextAttempt_idx' },
);
EventOutboxSchema.index(
  { status: 1, leaseUntil: 1 },
  { name: 'eventoutboxes_status_leaseUntil_idx' },
);
EventOutboxSchema.index(
  { status: 1, updatedAt: -1, _id: -1 },
  { name: 'eventoutboxes_status_updatedAt_idx' },
);

export const EventOutboxModel: Model<EventOutboxAttrs> =
  (mongoose.models['EventOutbox'] as Model<EventOutboxAttrs> | undefined) ??
  mongoose.model<EventOutboxAttrs>('EventOutbox', EventOutboxSchema, 'eventoutboxes');
