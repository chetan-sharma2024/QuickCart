import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  AGGREGATE_TYPES,
  AUDIT_ACTOR_TYPES,
  hasForbiddenOperatorKey,
  hasForbiddenSensitiveField,
  type AggregateType,
  type AuditActorType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface AuditLogAttrs {
  actorType: AuditActorType;
  actorId: Types.ObjectId | null;
  action: string;
  entityType: AggregateType;
  entityId: Types.ObjectId;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  correlationId: string;
  operationKey: string;
  occurredAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AuditLogDocument = HydratedDocument<AuditLogAttrs>;

function isSafeSnapshotOrUndefined(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !hasForbiddenOperatorKey(value) &&
    !hasForbiddenSensitiveField(value)
  );
}

export const AuditLogSchema = new Schema<AuditLogAttrs>(
  {
    actorType: {
      type: String,
      required: true,
      enum: AUDIT_ACTOR_TYPES,
    },
    actorId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    entityType: {
      type: String,
      required: true,
      enum: AGGREGATE_TYPES,
    },
    entityId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    before: {
      type: Schema.Types.Mixed,
      validate: {
        validator: isSafeSnapshotOrUndefined,
        message: 'Audit before snapshot must be a redacted JSON object',
      },
    },
    after: {
      type: Schema.Types.Mixed,
      validate: {
        validator: isSafeSnapshotOrUndefined,
        message: 'Audit after snapshot must be a redacted JSON object',
      },
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    correlationId: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },
    operationKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 4,
      maxlength: 160,
    },
    occurredAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'auditlogs',
  },
);

AuditLogSchema.pre('validate', function () {
  if (this.actorType === 'User' && this.actorId === null) {
    this.invalidate('actorId', 'actorId is required when actorType is "User"');
  }
});

// Defense-in-depth append-only enforcement: AuditLog records must never be updated or deleted.
const IMMUTABLE_AUDIT_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

for (const op of IMMUTABLE_AUDIT_OPERATIONS) {
  AuditLogSchema.pre(op, function () {
    throw new Error(`AuditLog collection is append-only; "${op}" is forbidden.`);
  });
}

AuditLogSchema.index({ operationKey: 1 }, { name: 'auditlogs_operationKey_uq', unique: true });
AuditLogSchema.index(
  { entityType: 1, entityId: 1, occurredAt: -1 },
  { name: 'auditlogs_entity_occurredAt_idx' },
);
AuditLogSchema.index({ actorId: 1, occurredAt: -1 }, { name: 'auditlogs_actor_occurredAt_idx' });
AuditLogSchema.index({ occurredAt: -1, _id: -1 }, { name: 'auditlogs_occurredAt_id_idx' });
AuditLogSchema.index(
  { action: 1, occurredAt: -1, _id: -1 },
  { name: 'auditlogs_action_occurredAt_idx' },
);
AuditLogSchema.index(
  { entityType: 1, occurredAt: -1, _id: -1 },
  { name: 'auditlogs_entityType_occurredAt_idx' },
);

export const AuditLogModel: Model<AuditLogAttrs> =
  (mongoose.models['AuditLog'] as Model<AuditLogAttrs> | undefined) ??
  mongoose.model<AuditLogAttrs>('AuditLog', AuditLogSchema, 'auditlogs');
