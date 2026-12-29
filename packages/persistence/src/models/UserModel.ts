import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  USER_ROLES,
  USER_STATUSES,
  normalizeEmail,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface UserDeliveryAddressRecord {
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state: string;
  postalCode: string;
  deliveryInstructions?: string;
}

export interface UserGeoPointRecord {
  type: 'Point';
  coordinates: [number, number];
}

const UserDeliveryAddressSchema = new Schema<UserDeliveryAddressRecord>(
  {
    line1: { type: String, required: true, trim: true, minlength: 3, maxlength: 160 },
    line2: { type: String, trim: true, maxlength: 160 },
    landmark: { type: String, trim: true, maxlength: 120 },
    city: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    state: { type: String, required: true, trim: true, minlength: 2, maxlength: 80 },
    postalCode: { type: String, required: true, trim: true, minlength: 3, maxlength: 20 },
    deliveryInstructions: { type: String, trim: true, maxlength: 300 },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const UserGeoPointSchema = new Schema<UserGeoPointRecord>(
  {
    type: { type: String, required: true, enum: ['Point'], default: 'Point' },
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
        message: 'deliveryLocation must be valid [lng, lat] coordinates',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const E164_PHONE_REGEX = /^\+[1-9]\d{7,14}$/;
const HTTPS_URL_REGEX = /^https:\/\/[^\s/$.?#].[^\s]*$/i;

export interface UserAttrs {
  name: string;
  email: string;
  normalizedEmail: string;
  passwordHash?: string;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  phone?: string;
  phoneVerifiedAt: Date | null;
  avatarUrl?: string;
  avatarPublicId?: string;
  sessionVersion: number;
  version: number;
  lastLoginAt: Date | null;
  lastSeenAt: Date | null;
  isAvailable: boolean;
  activeOrderId: Types.ObjectId | null;
  activeAssignmentId: Types.ObjectId | null;
  createdBy: Types.ObjectId | null;
  suspendedBy: Types.ObjectId | null;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  activatedAt: Date | null;
  defaultDeliveryAddress?: UserDeliveryAddressRecord | null;
  defaultDeliveryLocation?: UserGeoPointRecord | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type UserDocument = HydratedDocument<UserAttrs>;

export const UserSchema = new Schema<UserAttrs>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      maxlength: 254,
    },
    normalizedEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    passwordHash: {
      type: String,
      select: false,
      minlength: 20,
      maxlength: 200,
    },
    role: {
      type: String,
      required: true,
      enum: USER_ROLES,
      default: 'customer',
    },
    status: {
      type: String,
      required: true,
      enum: USER_STATUSES,
      default: 'PendingActivation',
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    phone: {
      type: String,
      trim: true,
      validate: {
        validator: (value: string | undefined) =>
          value === undefined || E164_PHONE_REGEX.test(value),
        message: 'Phone number must follow E.164 format',
      },
    },
    phoneVerifiedAt: {
      type: Date,
      default: null,
    },
    avatarUrl: {
      type: String,
      trim: true,
      maxlength: 1024,
      validate: {
        validator: (value: string | undefined) =>
          value === undefined || HTTPS_URL_REGEX.test(value),
        message: 'avatarUrl must be an HTTPS URL',
      },
    },
    avatarPublicId: {
      type: String,
      trim: true,
      maxlength: 256,
    },
    sessionVersion: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'sessionVersion must be a non-negative safe integer',
      },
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
    lastLoginAt: {
      type: Date,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: null,
    },
    isAvailable: {
      type: Boolean,
      required: true,
      default: false,
    },
    activeOrderId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    activeAssignmentId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    suspendedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    suspendedAt: {
      type: Date,
      default: null,
    },
    suspensionReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },
    activatedAt: {
      type: Date,
      default: null,
    },
    defaultDeliveryAddress: {
      type: UserDeliveryAddressSchema,
      default: null,
    },
    defaultDeliveryLocation: {
      type: UserGeoPointSchema,
      default: null,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'users',
  },
);

UserSchema.pre('validate', function () {
  if (this.email) {
    const canonical = normalizeEmail(this.email);
    if (!this.normalizedEmail) {
      this.normalizedEmail = canonical;
    } else if (this.normalizedEmail !== canonical) {
      this.invalidate('normalizedEmail', 'normalizedEmail must match canonical lowercase email');
    }
  }

  const hasOrderLock = this.activeOrderId !== null;
  const hasAssignmentLock = this.activeAssignmentId !== null;
  if (hasOrderLock !== hasAssignmentLock) {
    this.invalidate(
      'activeOrderId',
      'activeOrderId and activeAssignmentId must either both be null or both be set',
    );
  }

  if (this.status === 'Suspended') {
    if (!this.suspensionReason || this.suspensionReason.trim().length < 3) {
      this.invalidate('suspensionReason', 'suspensionReason is required when user is Suspended');
    }
    if (!this.suspendedAt) {
      this.invalidate('suspendedAt', 'suspendedAt is required when user is Suspended');
    }
  }
});

UserSchema.index({ normalizedEmail: 1 }, { name: 'users_normalizedEmail_uq', unique: true });
UserSchema.index(
  { role: 1, status: 1, isAvailable: 1, activeOrderId: 1, lastSeenAt: -1 },
  { name: 'users_courier_eligibility_idx' },
);
UserSchema.index({ role: 1, status: 1, createdAt: -1, _id: -1 }, { name: 'users_admin_list_idx' });
UserSchema.index({ createdAt: -1, _id: -1 }, { name: 'users_createdAt_id_idx' });

export const UserModel: Model<UserAttrs> =
  (mongoose.models['User'] as Model<UserAttrs> | undefined) ??
  mongoose.model<UserAttrs>('User', UserSchema, 'users');
