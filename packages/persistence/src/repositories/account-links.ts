import { Types } from 'mongoose';
import type { AccountLinkProvider } from '@quickcart/contracts';
import {
  AccountLinkModel,
  type AccountLinkAttrs,
  type AccountLinkDocument,
} from '../models/AccountLinkModel.js';
import type { PersistenceSession } from '../transactions.js';

export type AccountLinkRecord = AccountLinkAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export async function findAccountLinkByProviderSubject(
  provider: AccountLinkProvider,
  providerSubject: string,
  session?: PersistenceSession,
): Promise<AccountLinkRecord | null> {
  const query = AccountLinkModel.findOne({ provider, providerSubject }).lean<AccountLinkRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findAccountLinkByUser(
  userId: Types.ObjectId | string,
  provider: AccountLinkProvider,
  session?: PersistenceSession,
): Promise<AccountLinkRecord | null> {
  const objectId = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
  const query = AccountLinkModel.findOne({ userId: objectId, provider }).lean<AccountLinkRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function createAccountLink(
  input: {
    userId: Types.ObjectId;
    provider: AccountLinkProvider;
    providerSubject: string;
    linkedAt?: Date;
  },
  session?: PersistenceSession,
): Promise<AccountLinkDocument> {
  const doc = new AccountLinkModel({
    userId: input.userId,
    provider: input.provider,
    providerSubject: input.providerSubject,
    linkedAt: input.linkedAt ?? new Date(),
  });
  await doc.validate();
  await doc.save(session ? { session } : undefined);
  return doc;
}
