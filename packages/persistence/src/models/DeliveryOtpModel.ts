import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface DeliveryOtpAttrs {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  customerId: Types.ObjectId;
  codeVersion: number;
  ciphertext?: string;
  nonce?: string;
  authTag?: string;
  verifier?: string;
  encryptionKeyId: string;
  verifierKeyId: string;
  generatedAt: Date;
  expiresAt: Date;
  failedAttempts: number;
  totalFailedAttempts: number;
  maxAttempts: number;
  regenerationCount: number;
  lastRegeneratedAt: Date | null;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type DeliveryOtpDocument = HydratedDocument<DeliveryOtpAttrs>;

export const DeliveryOtpSchema = new Schema<DeliveryOtpAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    assignmentId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    customerId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    codeVersion: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'codeVersion must be a positive safe integer',
      },
    },
    ciphertext: {
      type: String,
      required: false,
      select: false,
      trim: true,
      minlength: 4,
      maxlength: 256,
    },
    nonce: {
      type: String,
      required: false,
      select: false,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },
    authTag: {
      type: String,
      required: false,
      select: false,
      trim: true,
      minlength: 8,
      maxlength: 128,
    },
    verifier: {
      type: String,
      required: false,
      select: false,
      trim: true,
      match: [/^[0-9a-f]{64}$/, 'verifier must be a 64-character HMAC-SHA256 hex digest'],
    },
    encryptionKeyId: {
      type: String,
      required: true,
      default: 'enc-v1',
      trim: true,
      minlength: 1,
      maxlength: 32,
    },
    verifierKeyId: {
      type: String,
      required: true,
      default: 'hmac-v1',
      trim: true,
      minlength: 1,
      maxlength: 32,
    },
    generatedAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    failedAttempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'failedAttempts must be a non-negative safe integer',
      },
    },
    totalFailedAttempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'totalFailedAttempts must be a non-negative safe integer',
      },
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 5,
      min: 1,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 1,
        message: 'maxAttempts must be a positive safe integer',
      },
    },
    regenerationCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'regenerationCount must be a non-negative safe integer',
      },
    },
    lastRegeneratedAt: {
      type: Date,
      default: null,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    invalidatedAt: {
      type: Date,
      default: null,
    },
    version: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: (value: number) => Number.isSafeInteger(value) && value >= 0,
        message: 'version must be a non-negative safe integer',
      },
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'deliveryotps',
  },
);

DeliveryOtpSchema.pre('validate', function () {
  const isTerminal = this.consumedAt !== null || this.invalidatedAt !== null;
  if (!isTerminal) {
    if (!this.ciphertext) {
      this.invalidate('ciphertext', 'ciphertext is required while DeliveryOtp is active');
    }
    if (!this.nonce) {
      this.invalidate('nonce', 'nonce is required while DeliveryOtp is active');
    }
    if (!this.authTag) {
      this.invalidate('authTag', 'authTag is required while DeliveryOtp is active');
    }
    if (!this.verifier) {
      this.invalidate('verifier', 'verifier is required while DeliveryOtp is active');
    }
  }
});

DeliveryOtpSchema.index(
  { assignmentId: 1 },
  { name: 'deliveryotps_assignmentId_uq', unique: true },
);
DeliveryOtpSchema.index({ orderId: 1 }, { name: 'deliveryotps_orderId_idx' });
DeliveryOtpSchema.index({ expiresAt: 1 }, { name: 'deliveryotps_expiresAt_idx' });

export const DeliveryOtpModel: Model<DeliveryOtpAttrs> =
  (mongoose.models['DeliveryOtp'] as Model<DeliveryOtpAttrs> | undefined) ??
  mongoose.model<DeliveryOtpAttrs>('DeliveryOtp', DeliveryOtpSchema, 'deliveryotps');
