import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { PAYMENT_METHODS, type PaymentMethod, isValidIanaTimeZone } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS, SUBDOCUMENT_SCHEMA_OPTIONS } from '../options.js';

export interface GeoPointRecord {
  type: 'Point';
  coordinates: [number, number];
}

export interface BusinessHoursSlotRecord {
  day: number;
  startMinute: number;
  endMinute: number;
}

export interface StoreSettingsAttrs {
  storeKey: 'default';
  name: string;
  contactPhone?: string;
  contactEmail?: string;
  location?: GeoPointRecord;
  deliveryRadiusMeters: number;
  currency: string;
  timeZone: string;
  businessHours: BusinessHoursSlotRecord[];
  isOrderingEnabled: boolean;
  closedReason?: string;
  minimumSubtotalMinor: number;
  deliveryFeeMinor: number;
  freeDeliveryThresholdMinor: number;
  enabledPaymentMethods: PaymentMethod[];
  courierPayoutMinor: number;
  reservationMinutes: number;
  offerMinutes: number;
  staleLocationSeconds: number;
  taxPolicyVersion?: string;
  version: number;
  adminGuardVersion: number;
  updatedBy: Types.ObjectId | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type StoreSettingsDocument = HydratedDocument<StoreSettingsAttrs>;

const GeoPointSubSchema = new Schema<GeoPointRecord>(
  {
    type: {
      type: String,
      enum: ['Point'],
      required: true,
    },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (coords: number[]) => {
          if (!Array.isArray(coords) || coords.length !== 2) {
            return false;
          }
          const [lng, lat] = coords;
          if (
            typeof lng !== 'number' ||
            typeof lat !== 'number' ||
            !Number.isFinite(lng) ||
            !Number.isFinite(lat)
          ) {
            return false;
          }
          if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
            return false;
          }
          return !(lng === 0 && lat === 0);
        },
        message: 'location.coordinates must be finite [lng, lat] and never [0, 0]',
      },
    },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

const BusinessHoursSlotSubSchema = new Schema<BusinessHoursSlotRecord>(
  {
    day: { type: Number, required: true, min: 0, max: 6 },
    startMinute: { type: Number, required: true, min: 0, max: 1439 },
    endMinute: { type: Number, required: true, min: 1, max: 1440 },
  },
  SUBDOCUMENT_SCHEMA_OPTIONS,
);

function isNonNegativeSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isPositiveSafeInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

export const StoreSettingsSchema = new Schema<StoreSettingsAttrs>(
  {
    storeKey: {
      type: String,
      required: true,
      trim: true,
      enum: ['default'],
      default: 'default',
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 120,
    },
    contactPhone: {
      type: String,
      trim: true,
      maxlength: 32,
    },
    contactEmail: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    location: {
      type: GeoPointSubSchema,
      required: false,
    },
    deliveryRadiusMeters: {
      type: Number,
      required: true,
      validate: {
        validator: isPositiveSafeInt,
        message: 'deliveryRadiusMeters must be a positive safe integer',
      },
    },
    currency: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      match: /^[A-Z]{3}$/,
      default: 'INR',
    },
    timeZone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
      validate: {
        validator: isValidIanaTimeZone,
        message: 'timeZone must be a valid IANA time zone',
      },
      default: 'Asia/Kolkata',
    },
    businessHours: {
      type: [BusinessHoursSlotSubSchema],
      required: true,
      default: [],
    },
    isOrderingEnabled: {
      type: Boolean,
      required: true,
      default: false,
    },
    closedReason: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    minimumSubtotalMinor: {
      type: Number,
      required: true,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    deliveryFeeMinor: {
      type: Number,
      required: true,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    freeDeliveryThresholdMinor: {
      type: Number,
      required: true,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    enabledPaymentMethods: {
      type: [{ type: String, enum: PAYMENT_METHODS }],
      required: true,
      default: [],
    },
    courierPayoutMinor: {
      type: Number,
      required: true,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    reservationMinutes: {
      type: Number,
      required: true,
      validate: { validator: isPositiveSafeInt, message: 'Must be a positive safe integer' },
    },
    offerMinutes: {
      type: Number,
      required: true,
      validate: { validator: isPositiveSafeInt, message: 'Must be a positive safe integer' },
    },
    staleLocationSeconds: {
      type: Number,
      required: true,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 5,
        message: 'staleLocationSeconds must be a safe integer >= 5',
      },
    },
    taxPolicyVersion: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    version: {
      type: Number,
      required: true,
      default: 0,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    adminGuardVersion: {
      type: Number,
      required: true,
      default: 0,
      validate: { validator: isNonNegativeSafeInt, message: 'Must be a nonnegative safe integer' },
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'storesettings',
  },
);

StoreSettingsSchema.pre('validate', function () {
  if (this.isOrderingEnabled && !this.location) {
    this.invalidate('location', 'Confirmed store location is required before ordering is enabled');
  }
  for (const slot of this.businessHours) {
    if (slot.endMinute <= slot.startMinute) {
      this.invalidate('businessHours', 'Business hours endMinute must exceed startMinute');
      break;
    }
  }
});

StoreSettingsSchema.index({ storeKey: 1 }, { name: 'storesettings_storeKey_uq', unique: true });

export const StoreSettingsModel: Model<StoreSettingsAttrs> =
  (mongoose.models['StoreSettings'] as Model<StoreSettingsAttrs> | undefined) ??
  mongoose.model<StoreSettingsAttrs>('StoreSettings', StoreSettingsSchema, 'storesettings');
