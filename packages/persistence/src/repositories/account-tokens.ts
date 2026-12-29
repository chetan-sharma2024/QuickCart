import type { Types, QueryFilter } from 'mongoose';
import type { AccountTokenPurpose, StaffRole } from '@quickcart/contracts';
import {
  AccountTokenModel,
  type AccountTokenAttrs,
  type AccountTokenDocument,
} from '../models/AccountTokenModel.js';
import type { PersistenceSession } from '../transactions.js';

export type AccountTokenRecord = Omit<AccountTokenAttrs, 'tokenDigest'> & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export async function createAccountToken(
  input: {
    userId: Types.ObjectId;
    purpose: AccountTokenPurpose;
    targetKey?: string;
    invitedRole?: StaffRole;
    tokenDigest: string;
    keyId: string;
    expiresAt: Date;
    purgeAt: Date;
    maxAttempts: number;
    issuedBy?: Types.ObjectId | null;
    generation: number;
  },
  session?: PersistenceSession,
): Promise<AccountTokenDocument> {
  const doc = new AccountTokenModel({
    userId: input.userId,
    purpose: input.purpose,
    ...(input.targetKey !== undefined ? { targetKey: input.targetKey } : {}),
    ...(input.invitedRole !== undefined ? { invitedRole: input.invitedRole } : {}),
    tokenDigest: input.tokenDigest,
    keyId: input.keyId,
    expiresAt: input.expiresAt,
    purgeAt: input.purgeAt,
    attemptCount: 0,
    maxAttempts: input.maxAttempts,
    consumedAt: null,
    revokedAt: null,
    issuedBy: input.issuedBy ?? null,
    generation: input.generation,
  });
  await doc.validate();
  await doc.save(session ? { session } : undefined);
  return doc;
}

export async function revokeActiveAccountTokens(
  userId: Types.ObjectId,
  purpose: AccountTokenPurpose,
  now: Date,
  session?: PersistenceSession,
): Promise<number> {
  const result = await AccountTokenModel.updateMany(
    {
      userId,
      purpose,
      consumedAt: null,
      revokedAt: null,
    },
    {
      $set: { revokedAt: now },
    },
    session ? { session } : undefined,
  ).exec();
  return result.modifiedCount;
}

export async function getLatestAccountTokenForUser(
  userId: Types.ObjectId,
  purpose: AccountTokenPurpose,
  session?: PersistenceSession,
): Promise<AccountTokenRecord | null> {
  const query = AccountTokenModel.findOne({ userId, purpose })
    .sort({ createdAt: -1, _id: -1 })
    .lean<AccountTokenRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findAccountTokenByDigestLean(
  purpose: AccountTokenPurpose,
  tokenDigest: string,
  session?: PersistenceSession,
): Promise<AccountTokenRecord | null> {
  const query = AccountTokenModel.findOne({ purpose, tokenDigest }).lean<AccountTokenRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function consumeAccountTokenByDigestAtomic(
  input: {
    purpose: AccountTokenPurpose;
    tokenDigest: string;
    now: Date;
    userId?: Types.ObjectId;
    targetKey?: string;
  },
  session?: PersistenceSession,
): Promise<AccountTokenRecord | null> {
  const filter: QueryFilter<AccountTokenAttrs> = {
    purpose: input.purpose,
    tokenDigest: input.tokenDigest,
    consumedAt: null,
    revokedAt: null,
    expiresAt: { $gt: input.now },
    $expr: { $lt: ['$attemptCount', '$maxAttempts'] },
  };
  if (input.userId) {
    filter.userId = input.userId;
  }
  if (input.targetKey !== undefined) {
    filter.targetKey = input.targetKey;
  }

  const query = AccountTokenModel.findOneAndUpdate(
    filter,
    {
      $set: { consumedAt: input.now },
    },
    {
      returnDocument: 'after',
    },
  ).lean<AccountTokenRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function incrementFailedPhoneOtpAttemptAtomic(
  input: {
    userId: Types.ObjectId;
    targetKey: string;
    now: Date;
  },
  session?: PersistenceSession,
): Promise<AccountTokenRecord | null> {
  const query = AccountTokenModel.findOneAndUpdate(
    {
      userId: input.userId,
      purpose: 'PhoneVerify',
      targetKey: input.targetKey,
      consumedAt: null,
      revokedAt: null,
      expiresAt: { $gt: input.now },
      $expr: { $lt: ['$attemptCount', '$maxAttempts'] },
    },
    {
      $inc: { attemptCount: 1 },
    },
    {
      sort: { createdAt: -1, _id: -1 },
      returnDocument: 'after',
    },
  ).lean<AccountTokenRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}
