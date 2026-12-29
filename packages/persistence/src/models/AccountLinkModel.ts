import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { ACCOUNT_LINK_PROVIDERS, type AccountLinkProvider } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface AccountLinkAttrs {
  userId: Types.ObjectId;
  provider: AccountLinkProvider;
  providerSubject: string;
  linkedAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AccountLinkDocument = HydratedDocument<AccountLinkAttrs>;

export const AccountLinkSchema = new Schema<AccountLinkAttrs>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    provider: {
      type: String,
      required: true,
      enum: ACCOUNT_LINK_PROVIDERS,
    },
    providerSubject: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 256,
    },
    linkedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'accountlinks',
  },
);

AccountLinkSchema.index(
  { provider: 1, providerSubject: 1 },
  { name: 'accountlinks_provider_subject_uq', unique: true },
);
AccountLinkSchema.index(
  { userId: 1, provider: 1 },
  { name: 'accountlinks_user_provider_uq', unique: true },
);

export const AccountLinkModel: Model<AccountLinkAttrs> =
  (mongoose.models['AccountLink'] as Model<AccountLinkAttrs> | undefined) ??
  mongoose.model<AccountLinkAttrs>('AccountLink', AccountLinkSchema, 'accountlinks');
