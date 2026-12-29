import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface UserSessionAttrs {
  userId: Types.ObjectId;
  sessionId: string;
  sessionVersion: number;
  expiresAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date | null;
  purgeAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type UserSessionDocument = HydratedDocument<UserSessionAttrs>;

export const UserSessionSchema = new Schema<UserSessionAttrs>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    sessionId: {
      type: String,
      required: true,
      trim: true,
      minlength: 16,
      maxlength: 128,
    },
    sessionVersion: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'sessionVersion must be a non-negative integer',
      },
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: null,
    },
    purgeAt: {
      type: Date,
      required: true,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'usersessions',
  },
);

UserSessionSchema.pre('validate', function () {
  if (this.purgeAt.getTime() < this.expiresAt.getTime()) {
    this.invalidate('purgeAt', 'purgeAt cannot precede expiresAt');
  }
});

UserSessionSchema.index({ sessionId: 1 }, { name: 'usersessions_sessionId_uq', unique: true });
UserSessionSchema.index({ userId: 1, revokedAt: 1 }, { name: 'usersessions_user_revokedAt_idx' });

export const UserSessionModel: Model<UserSessionAttrs> =
  (mongoose.models['UserSession'] as Model<UserSessionAttrs> | undefined) ??
  mongoose.model<UserSessionAttrs>('UserSession', UserSessionSchema, 'usersessions');
