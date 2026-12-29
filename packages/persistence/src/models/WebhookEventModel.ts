import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  JOB_STATUSES,
  hasForbiddenOperatorKey,
  hasForbiddenSensitiveField,
  type JobStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface WebhookEventAttrs {
  provider: 'stripe';
  providerEventId: string;
  eventType: string;
  objectId: string | null;
  payloadDigest: string;
  orderId: Types.ObjectId | null;
  paymentAttemptId: Types.ObjectId | null;
  refundId: Types.ObjectId | null;
  safePayload: Record<string, unknown>;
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
  receivedAt: Date;
  purgeAt: Date | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type WebhookEventDocument = HydratedDocument<WebhookEventAttrs>;

export const WebhookEventSchema = new Schema<WebhookEventAttrs>(
  {
    provider: {
      type: String,
      required: true,
      enum: ['stripe'],
      default: 'stripe',
    },
    providerEventId: {
      type: String,
      required: true,
      trim: true,
      minlength: 4,
      maxlength: 160,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    objectId: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    payloadDigest: {
      type: String,
      required: true,
      trim: true,
      match: [/^[0-9a-f]{64}$/, 'payloadDigest must be a 64-character SHA-256 hex digest'],
    },
    orderId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    paymentAttemptId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    refundId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    safePayload: {
      type: Schema.Types.Mixed,
      required: true,
      default: () => ({}),
      validate: {
        validator: (value: unknown) =>
          value !== null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          !hasForbiddenOperatorKey(value) &&
          !hasForbiddenSensitiveField(value),
        message:
          'safePayload must contain only allowlisted correlation/state fields without secrets or raw bodies',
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
      max: 100,
      validate: {
        validator: Number.isSafeInteger,
        message: 'attemptCount must be a safe integer',
      },
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
      max: 50,
      validate: {
        validator: Number.isSafeInteger,
        message: 'maxAttempts must be a safe integer',
      },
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
      minlength: 8,
      maxlength: 128,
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
      match: [/^[A-Z][A-Z0-9_]{1,63}$/, 'lastErrorCode must be UPPER_SNAKE_CASE'],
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
    receivedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    purgeAt: {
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
    collection: 'webhookevents',
  },
);

WebhookEventSchema.index(
  { provider: 1, providerEventId: 1 },
  { name: 'webhookevents_provider_eventId_uq', unique: true },
);
WebhookEventSchema.index(
  { status: 1, nextAttemptAt: 1, _id: 1 },
  { name: 'webhookevents_status_nextAttempt_idx' },
);
WebhookEventSchema.index({ status: 1, leaseUntil: 1 }, { name: 'webhookevents_leaseUntil_idx' });
WebhookEventSchema.index({ objectId: 1, receivedAt: -1 }, { name: 'webhookevents_objectId_idx' });
WebhookEventSchema.index(
  { status: 1, receivedAt: -1, _id: -1 },
  { name: 'webhookevents_status_receivedAt_idx' },
);

export const WebhookEventModel: Model<WebhookEventAttrs> =
  (mongoose.models['WebhookEvent'] as Model<WebhookEventAttrs> | undefined) ??
  mongoose.model<WebhookEventAttrs>('WebhookEvent', WebhookEventSchema, 'webhookevents');
