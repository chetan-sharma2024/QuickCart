import type { Types } from 'mongoose';
import {
  UserSessionModel,
  type UserSessionAttrs,
  type UserSessionDocument,
} from '../models/UserSessionModel.js';
import type { PersistenceSession } from '../transactions.js';

export type UserSessionRecord = UserSessionAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export async function createUserSession(
  input: {
    userId: Types.ObjectId;
    sessionId: string;
    sessionVersion: number;
    expiresAt: Date;
    purgeAt: Date;
    lastSeenAt?: Date | null;
  },
  session?: PersistenceSession,
): Promise<UserSessionDocument> {
  const doc = new UserSessionModel({
    userId: input.userId,
    sessionId: input.sessionId,
    sessionVersion: input.sessionVersion,
    expiresAt: input.expiresAt,
    revokedAt: null,
    lastSeenAt: input.lastSeenAt ?? new Date(),
    purgeAt: input.purgeAt,
  });
  await doc.validate();
  await doc.save(session ? { session } : undefined);
  return doc;
}

export async function findUserSessionBySessionIdLean(
  sessionId: string,
  session?: PersistenceSession,
): Promise<UserSessionRecord | null> {
  const query = UserSessionModel.findOne({ sessionId }).lean<UserSessionRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function revokeUserSessionById(
  sessionId: string,
  now: Date,
  session?: PersistenceSession,
): Promise<boolean> {
  const result = await UserSessionModel.updateOne(
    {
      sessionId,
      revokedAt: null,
    },
    {
      $set: { revokedAt: now },
    },
    session ? { session } : undefined,
  ).exec();
  return result.modifiedCount > 0;
}

export async function revokeAllUserSessionsForUser(
  userId: Types.ObjectId,
  now: Date,
  session?: PersistenceSession,
): Promise<number> {
  const result = await UserSessionModel.updateMany(
    {
      userId,
      revokedAt: null,
    },
    {
      $set: { revokedAt: now },
    },
    session ? { session } : undefined,
  ).exec();
  return result.modifiedCount;
}

export async function touchUserSessionLastSeen(sessionId: string, now: Date): Promise<void> {
  await UserSessionModel.updateOne(
    {
      sessionId,
      revokedAt: null,
      expiresAt: { $gt: now },
    },
    {
      $set: { lastSeenAt: now },
    },
  ).exec();
}

export async function touchUserSessionLastSeenThrottled(
  sessionId: string,
  now: Date,
  minIntervalMs: number,
): Promise<boolean> {
  const cutoff = new Date(now.getTime() - Math.max(0, minIntervalMs));
  const result = await UserSessionModel.updateOne(
    {
      sessionId,
      revokedAt: null,
      expiresAt: { $gt: now },
      $or: [{ lastSeenAt: null }, { lastSeenAt: { $lte: cutoff } }],
    },
    {
      $set: { lastSeenAt: now },
    },
  ).exec();
  return result.modifiedCount > 0;
}
