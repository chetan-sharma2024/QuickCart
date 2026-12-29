import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  AUDIT_ACTOR_TYPES,
  ORDER_STATUSES,
  type AuditActorType,
  type OrderStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface OrderStatusHistoryAttrs {
  orderId: Types.ObjectId;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: AuditActorType;
  actorId: Types.ObjectId | null;
  reason: string;
  operationKey: string;
  assignmentId?: Types.ObjectId | null;
  orderVersion?: number | null;
  occurredAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type OrderStatusHistoryDocument = HydratedDocument<OrderStatusHistoryAttrs>;

export const OrderStatusHistorySchema = new Schema<OrderStatusHistoryAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    fromStatus: {
      type: String,
      enum: ORDER_STATUSES,
      default: null,
    },
    toStatus: {
      type: String,
      required: true,
      enum: ORDER_STATUSES,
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
      maxlength: 300,
    },
    operationKey: {
      type: String,
      required: true,
      trim: true,
      minlength: 4,
      maxlength: 160,
    },
    assignmentId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    orderVersion: {
      type: Number,
      min: 0,
      default: null,
      validate: {
        validator: (value: number | null) => value === null || Number.isSafeInteger(value),
        message: 'orderVersion must be a non-negative safe integer when provided',
      },
    },
    occurredAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'orderstatushistories',
  },
);

OrderStatusHistorySchema.pre('validate', function () {
  if (this.actorType === 'User' && this.actorId === null) {
    this.invalidate('actorId', 'actorId is required when actorType is "User"');
  }
});

// Defense-in-depth append-only enforcement: OrderStatusHistory is immutable once written.
const IMMUTABLE_HISTORY_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

for (const op of IMMUTABLE_HISTORY_OPERATIONS) {
  OrderStatusHistorySchema.pre(op, function () {
    throw new Error(`OrderStatusHistory collection is append-only; "${op}" is forbidden.`);
  });
}

OrderStatusHistorySchema.index(
  { operationKey: 1 },
  { name: 'orderstatushistories_operationKey_uq', unique: true },
);
OrderStatusHistorySchema.index(
  { orderId: 1, occurredAt: 1, _id: 1 },
  { name: 'orderstatushistories_order_occurred_idx' },
);

export const OrderStatusHistoryModel: Model<OrderStatusHistoryAttrs> =
  (mongoose.models['OrderStatusHistory'] as Model<OrderStatusHistoryAttrs> | undefined) ??
  mongoose.model<OrderStatusHistoryAttrs>(
    'OrderStatusHistory',
    OrderStatusHistorySchema,
    'orderstatushistories',
  );
