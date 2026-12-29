import { Types, type QueryFilter } from 'mongoose';
import { normalizeEmail, type UserRole, type UserStatus } from '@quickcart/contracts';
import { UserModel, type UserAttrs, type UserDocument } from '../models/UserModel.js';
import type { PersistenceSession } from '../transactions.js';

export type UserRecord = UserAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface UserAuthSecretRecord extends UserRecord {
  passwordHash?: string;
}

export interface AdminUsersCursorPosition {
  createdAt: Date;
  id: Types.ObjectId;
}

export interface ListAdminUsersInput {
  role?: UserRole;
  status?: UserStatus;
  q?: string;
  limit: number;
  cursor?: AdminUsersCursorPosition;
}

export interface ListAdminUsersResult {
  items: UserRecord[];
  hasMore: boolean;
}

export function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isUserOnline(
  lastSeenAt: Date | null | undefined,
  status: UserStatus,
  now: Date,
  heartbeatCutoffSeconds: number,
): boolean {
  if (status !== 'Active' || !lastSeenAt) {
    return false;
  }
  const ageMs = now.getTime() - lastSeenAt.getTime();
  return ageMs >= 0 && ageMs <= heartbeatCutoffSeconds * 1000;
}

export async function findUserByIdLean(
  userId: Types.ObjectId | string,
  session?: PersistenceSession,
): Promise<UserRecord | null> {
  const objectId = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
  const query = UserModel.findById(objectId).lean<UserRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findUserByIdWithPasswordHash(
  userId: Types.ObjectId | string,
  session?: PersistenceSession,
): Promise<UserAuthSecretRecord | null> {
  const objectId = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
  const query = UserModel.findById(objectId).select('+passwordHash').lean<UserAuthSecretRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findUserByNormalizedEmailLean(
  email: string,
  session?: PersistenceSession,
): Promise<UserRecord | null> {
  const canonical = normalizeEmail(email);
  const query = UserModel.findOne({ normalizedEmail: canonical }).lean<UserRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findUserByEmailWithPasswordHash(
  email: string,
  session?: PersistenceSession,
): Promise<UserAuthSecretRecord | null> {
  const canonical = normalizeEmail(email);
  const query = UserModel.findOne({ normalizedEmail: canonical })
    .select('+passwordHash')
    .lean<UserAuthSecretRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function createUserDocument(
  attrs: Partial<UserAttrs> &
    Pick<UserAttrs, 'name' | 'email' | 'normalizedEmail' | 'role' | 'status'>,
  session?: PersistenceSession,
): Promise<UserDocument> {
  const doc = new UserModel(attrs);
  await doc.validate();
  await doc.save(session ? { session } : undefined);
  return doc;
}

export async function countActiveAdmins(session?: PersistenceSession): Promise<number> {
  const query = UserModel.countDocuments({ role: 'admin', status: 'Active' });
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findActiveAdminUserIds(
  session?: PersistenceSession,
): Promise<Types.ObjectId[]> {
  const query = UserModel.find({ role: 'admin', status: 'Active' }, { _id: 1 }).lean<
    Array<{ _id: Types.ObjectId }>
  >();
  if (session) {
    query.session(session);
  }
  const rows = await query.exec();
  return rows.map((row) => row._id);
}

export async function listUsersForAdmin(input: ListAdminUsersInput): Promise<ListAdminUsersResult> {
  const conditions: QueryFilter<UserAttrs>[] = [];

  if (input.role) {
    conditions.push({ role: input.role });
  }
  if (input.status) {
    conditions.push({ status: input.status });
  }
  if (input.q && input.q.trim().length > 0) {
    const escaped = escapeRegexLiteral(input.q.trim());
    const pattern = new RegExp(escaped, 'i');
    conditions.push({
      $or: [{ name: pattern }, { normalizedEmail: pattern }, { phone: pattern }],
    });
  }
  if (input.cursor) {
    conditions.push({
      $or: [
        { createdAt: { $lt: input.cursor.createdAt } },
        { createdAt: { $eq: input.cursor.createdAt }, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter: QueryFilter<UserAttrs> =
    conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0]! : { $and: conditions };

  const rows = await UserModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<UserRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export async function findUsersByIdsMap(
  userIds: readonly Types.ObjectId[],
  session?: PersistenceSession,
): Promise<Map<string, UserRecord>> {
  const uniqueIds = Array.from(new Set(userIds.map((id) => id.toHexString()))).map(
    (hex) => new Types.ObjectId(hex),
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }
  const rows = await UserModel.find(
    { _id: { $in: uniqueIds } },
    null,
    session ? { session } : undefined,
  )
    .lean<UserRecord[]>()
    .exec();
  const map = new Map<string, UserRecord>();
  for (const row of rows) {
    map.set(row._id.toHexString(), row);
  }
  return map;
}

export async function findUserIdsMatchingOrderSearch(
  query: string,
  limit = 100,
): Promise<Types.ObjectId[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const escaped = escapeRegexLiteral(trimmed);
  const pattern = new RegExp(escaped, 'i');
  const rows = await UserModel.find(
    {
      $or: [{ name: pattern }, { normalizedEmail: pattern }, { phone: pattern }],
    },
    { _id: 1 },
  )
    .limit(Math.max(1, Math.min(limit, 250)))
    .lean<Array<{ _id: Types.ObjectId }>>()
    .exec();
  return rows.map((row) => row._id);
}

export async function touchUserLastSeenThrottled(
  userId: Types.ObjectId | string,
  now: Date,
  minIntervalMs: number,
): Promise<boolean> {
  const objectId = typeof userId === 'string' ? new Types.ObjectId(userId) : userId;
  const cutoff = new Date(now.getTime() - Math.max(0, minIntervalMs));
  const result = await UserModel.updateOne(
    {
      _id: objectId,
      status: 'Active',
      $or: [{ lastSeenAt: null }, { lastSeenAt: { $lte: cutoff } }],
    },
    {
      $set: { lastSeenAt: now },
    },
  ).exec();
  return result.modifiedCount > 0;
}
