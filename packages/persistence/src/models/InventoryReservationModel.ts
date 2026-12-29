import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { RESERVATION_STATUSES, type ReservationStatus } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface InventoryReservationItemRecord {
  productId: Types.ObjectId;
  quantity: number;
}

export interface InventoryReservationAttrs {
  orderId: Types.ObjectId;
  customerId: Types.ObjectId;
  status: ReservationStatus;
  items: InventoryReservationItemRecord[];
  reservationMinutes: number;
  expiresAt: Date;
  releasedAt: Date | null;
  releaseReason?: string | null;
  committedAt: Date | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type InventoryReservationDocument = HydratedDocument<InventoryReservationAttrs>;

const InventoryReservationItemSubSchema = new Schema<InventoryReservationItemRecord>(
  {
    productId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'quantity must be a positive safe integer',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

export const InventoryReservationSchema = new Schema<InventoryReservationAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    status: {
      type: String,
      required: true,
      enum: RESERVATION_STATUSES,
      default: 'Active',
    },
    items: {
      type: [InventoryReservationItemSubSchema],
      required: true,
      validate: {
        validator: (value: InventoryReservationItemRecord[]) =>
          Array.isArray(value) && value.length >= 1,
        message: 'Reservation must contain at least one item',
      },
    },
    reservationMinutes: {
      type: Number,
      required: true,
      min: 1,
      max: 1440,
      validate: {
        validator: Number.isSafeInteger,
        message: 'reservationMinutes must be a positive safe integer',
      },
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    releasedAt: {
      type: Date,
      default: null,
    },
    releaseReason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
    committedAt: {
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
    collection: 'inventoryreservations',
  },
);

InventoryReservationSchema.index(
  { orderId: 1 },
  { name: 'inventoryreservations_orderId_uq', unique: true },
);
InventoryReservationSchema.index(
  { status: 1, expiresAt: 1, _id: 1 },
  { name: 'inventoryreservations_status_expires_idx' },
);
InventoryReservationSchema.index(
  { customerId: 1, createdAt: -1 },
  { name: 'inventoryreservations_customer_created_idx' },
);

export const InventoryReservationModel: Model<InventoryReservationAttrs> =
  (mongoose.models['InventoryReservation'] as Model<InventoryReservationAttrs> | undefined) ??
  mongoose.model<InventoryReservationAttrs>(
    'InventoryReservation',
    InventoryReservationSchema,
    'inventoryreservations',
  );
