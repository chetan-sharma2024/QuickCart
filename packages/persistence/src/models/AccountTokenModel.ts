import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  ACCOUNT_TOKEN_PURPOSES,
  STAFF_ROLES,
  type AccountTokenPurpose,
  type StaffRole,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface AccountTokenAttrs {
  userId: Types.ObjectId;
  purpose: AccountTokenPurpose;
  targetKey?: string;
  invitedRole?: StaffRole;
  tokenDigest: string;
  keyId: string;
  expiresAt: Date;
  purgeAt: Date;
  attemptCount: number;
  maxAttempts: number;
  consumedAt: Date | null;
  revokedAt: Date | null;
  issuedBy: Types.ObjectId | null;
  generation: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AccountTokenDocument = HydratedDocument<AccountTokenAttrs>;

export const AccountTokenSchema = new Schema<AccountTokenAttrs>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    purpose: {
      type: String,
      required: true,
      enum: ACCOUNT_TOKEN_PURPOSES,
    },
    targetKey: {
      type: String,
      trim: true,
      maxlength: 254,
    },
    invitedRole: {
      type: String,
      enum: STAFF_ROLES,
    },
    tokenDigest: {
      type: String,
      required: true,
      select: false,
      trim: true,
      minlength: 32,
      maxlength: 256,
    },
    keyId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    purgeAt: {
      type: Date,
      required: true,
    },
    attemptCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'attemptCount must be a non-negative integer',
      },
    },
    maxAttempts: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      max: 20,
      validate: {
        validator: Number.isSafeInteger,
        message: 'maxAttempts must be a positive integer',
      },
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    issuedBy: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    generation: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: 'generation must be a positive integer',
      },
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'accounttokens',
  },
);

AccountTokenSchema.pre('validate', function () {
  if (this.purpose === 'StaffInvite') {
    if (this.invitedRole !== 'admin' && this.invitedRole !== 'delivery') {
      this.invalidate('invitedRole', 'invitedRole is required for StaffInvite tokens');
    }
  } else if (this.invitedRole !== undefined) {
    this.invalidate('invitedRole', 'invitedRole is only permitted for StaffInvite tokens');
  }

  if (this.purgeAt.getTime() < this.expiresAt.getTime()) {
    this.invalidate('purgeAt', 'purgeAt cannot precede expiresAt');
  }
});

AccountTokenSchema.index(
  { tokenDigest: 1 },
  { name: 'accounttokens_tokenDigest_uq', unique: true },
);
AccountTokenSchema.index(
  { userId: 1, purpose: 1, createdAt: -1 },
  { name: 'accounttokens_user_purpose_created_idx' },
);

export const AccountTokenModel: Model<AccountTokenAttrs> =
  (mongoose.models['AccountToken'] as Model<AccountTokenAttrs> | undefined) ??
  mongoose.model<AccountTokenAttrs>('AccountToken', AccountTokenSchema, 'accounttokens');
