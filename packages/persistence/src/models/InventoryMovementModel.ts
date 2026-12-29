import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  AUDIT_ACTOR_TYPES,
  INVENTORY_MOVEMENT_TYPES,
  type AuditActorType,
  type InventoryMovementType,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface InventoryMovementAttrs {
  productId: Types.ObjectId;
  orderId?: Types.ObjectId;
  reservationId?: Types.ObjectId;
  type: InventoryMovementType;
  onHandDelta: number;
  reservedDelta: number;
  onHandAfter: number;
  reservedAfter: number;
  operationKey: string;
  actorType: AuditActorType;
  actorId: Types.ObjectId | null;
  reason: string;
  occurredAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type InventoryMovementDocument = HydratedDocument<InventoryMovementAttrs>;

export const InventoryMovementSchema = new Schema<InventoryMovementAttrs>(
  {
    productId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      required: false,
    },
    reservationId: {
      type: Schema.Types.ObjectId,
      required: false,
    },
    type: {
      type: String,
      required: true,
      enum: INVENTORY_MOVEMENT_TYPES,
    },
    onHandDelta: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isSafeInteger,
        message: 'onHandDelta must be a safe integer',
      },
    },
    reservedDelta: {
      type: Number,
      required: true,
      validate: {
        validator: Number.isSafeInteger,
        message: 'reservedDelta must be a safe integer',
      },
    },
    onHandAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'onHandAfter must be a non-negative safe integer',
      },
    },
    reservedAfter: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'reservedAfter must be a non-negative safe integer',
      },
    },
    operationKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 4,
      maxlength: 160,
    },
    actorType: {
      type: String,
      required: true,
      enum: AUDIT_ACTOR_TYPES,
    },
    actorId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 500,
    },
    occurredAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'inventorymovements',
  },
);

InventoryMovementSchema.pre('validate', function () {
  if (this.actorType === 'User' && this.actorId === null) {
    this.invalidate('actorId', 'actorId is required when actorType is "User"');
  }
  if (this.reservedAfter > this.onHandAfter) {
    this.invalidate('reservedAfter', 'reservedAfter cannot exceed onHandAfter');
  }
});

// Defense-in-depth append-only enforcement: InventoryMovement records must never be updated or deleted.
const IMMUTABLE_MOVEMENT_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

for (const op of IMMUTABLE_MOVEMENT_OPERATIONS) {
  InventoryMovementSchema.pre(op, function () {
    throw new Error(`InventoryMovement collection is append-only; "${op}" is forbidden.`);
  });
}

InventoryMovementSchema.index(
  { operationKey: 1 },
  { name: 'inventorymovements_operationKey_uq', unique: true },
);
InventoryMovementSchema.index(
  { productId: 1, occurredAt: -1, _id: -1 },
  { name: 'inventorymovements_product_occurred_id_idx' },
);
InventoryMovementSchema.index(
  { orderId: 1, occurredAt: 1 },
  { name: 'inventorymovements_order_occurred_idx' },
);
InventoryMovementSchema.index(
  { occurredAt: -1, _id: -1 },
  { name: 'inventorymovements_occurred_id_idx' },
);
InventoryMovementSchema.index(
  { type: 1, occurredAt: -1, _id: -1 },
  { name: 'inventorymovements_type_occurred_id_idx' },
);

export const InventoryMovementModel: Model<InventoryMovementAttrs> =
  (mongoose.models['InventoryMovement'] as Model<InventoryMovementAttrs> | undefined) ??
  mongoose.model<InventoryMovementAttrs>(
    'InventoryMovement',
    InventoryMovementSchema,
    'inventorymovements',
  );
