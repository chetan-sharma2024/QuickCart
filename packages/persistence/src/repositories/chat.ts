import type { Types } from 'mongoose';
import type { ChatSenderRole } from '@quickcart/contracts';
import { ChatMessageModel, type ChatMessageAttrs } from '../models/ChatMessageModel.js';
import { ChatReadStateModel, type ChatReadStateAttrs } from '../models/ChatReadStateModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export interface ChatMessageRecord extends ChatMessageAttrs {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatReadStateRecord extends ChatReadStateAttrs {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatKeysetCursor {
  createdAt: Date;
  id: Types.ObjectId;
}

export interface InsertChatMessageInput {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  senderId: Types.ObjectId;
  senderRole: ChatSenderRole;
  clientMessageId: string;
  text: string;
  purgeAt: Date | null;
  createdAt?: Date;
}

export interface InsertChatMessageResult {
  record: ChatMessageRecord;
  created: boolean;
}

export async function insertChatMessageIdempotent(
  input: InsertChatMessageInput,
  session?: PersistenceSession,
): Promise<InsertChatMessageResult> {
  try {
    const [created] = await ChatMessageModel.create(
      [
        {
          orderId: input.orderId,
          assignmentId: input.assignmentId,
          senderId: input.senderId,
          senderRole: input.senderRole,
          clientMessageId: input.clientMessageId,
          text: input.text,
          purgeAt: input.purgeAt,
          ...(input.createdAt ? { createdAt: input.createdAt, updatedAt: input.createdAt } : {}),
        },
      ],
      session ? { session } : undefined,
    );
    if (!created) {
      throw new Error('Failed to create ChatMessage document.');
    }
    return {
      record: created.toObject() as ChatMessageRecord,
      created: true,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }
    const existing = await findChatMessageByClientKeyLean(
      input.assignmentId,
      input.senderId,
      input.clientMessageId,
      session,
    );
    if (!existing) {
      throw error;
    }
    return {
      record: existing,
      created: false,
    };
  }
}

export async function findChatMessageByClientKeyLean(
  assignmentId: Types.ObjectId,
  senderId: Types.ObjectId,
  clientMessageId: string,
  session?: PersistenceSession,
): Promise<ChatMessageRecord | null> {
  return ChatMessageModel.findOne(
    { assignmentId, senderId, clientMessageId },
    null,
    session ? { session } : undefined,
  )
    .lean<ChatMessageRecord>()
    .exec();
}

export async function findChatMessageByIdInAssignmentLean(
  assignmentId: Types.ObjectId,
  messageId: Types.ObjectId,
  session?: PersistenceSession,
): Promise<ChatMessageRecord | null> {
  return ChatMessageModel.findOne(
    { _id: messageId, assignmentId },
    null,
    session ? { session } : undefined,
  )
    .lean<ChatMessageRecord>()
    .exec();
}

export async function countRecentChatMessagesBySenderSince(
  senderId: Types.ObjectId,
  sinceDate: Date,
  assignmentId?: Types.ObjectId,
  session?: PersistenceSession,
): Promise<number> {
  const filter: Record<string, unknown> = {
    senderId,
    createdAt: { $gte: sinceDate },
    ...(assignmentId ? { assignmentId } : {}),
  };
  return ChatMessageModel.countDocuments(filter, session ? { session } : undefined).exec();
}

export interface ListChatMessagesPageInput {
  assignmentId: Types.ObjectId;
  retentionCutoff: Date;
  limit: number;
  before?: ChatKeysetCursor;
  after?: ChatKeysetCursor;
}

export interface ListChatMessagesPageResult {
  items: ChatMessageRecord[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export async function listChatMessagesPage(
  input: ListChatMessagesPageInput,
  session?: PersistenceSession,
): Promise<ListChatMessagesPageResult> {
  const baseFilter: Record<string, unknown> = {
    assignmentId: input.assignmentId,
    createdAt: { $gte: input.retentionCutoff },
  };

  if (input.after) {
    const queryFilter: Record<string, unknown> = {
      $and: [
        baseFilter,
        {
          $or: [
            { createdAt: { $gt: input.after.createdAt } },
            { createdAt: input.after.createdAt, _id: { $gt: input.after.id } },
          ],
        },
      ],
    };
    const rows = await ChatMessageModel.find(queryFilter, null, session ? { session } : undefined)
      .sort({ createdAt: 1, _id: 1 })
      .limit(input.limit + 1)
      .lean<ChatMessageRecord[]>()
      .exec();
    const hasMoreAfter = rows.length > input.limit;
    const items = hasMoreAfter ? rows.slice(0, input.limit) : rows;
    return {
      items,
      hasMoreBefore: false,
      hasMoreAfter,
    };
  }

  if (input.before) {
    const queryFilter: Record<string, unknown> = {
      $and: [
        baseFilter,
        {
          $or: [
            { createdAt: { $lt: input.before.createdAt } },
            { createdAt: input.before.createdAt, _id: { $lt: input.before.id } },
          ],
        },
      ],
    };
    const rowsDesc = await ChatMessageModel.find(
      queryFilter,
      null,
      session ? { session } : undefined,
    )
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .lean<ChatMessageRecord[]>()
      .exec();
    const hasMoreBefore = rowsDesc.length > input.limit;
    const slicedDesc = hasMoreBefore ? rowsDesc.slice(0, input.limit) : rowsDesc;
    return {
      items: slicedDesc.reverse(),
      hasMoreBefore,
      hasMoreAfter: false,
    };
  }

  // Initial thread view: latest `limit` messages returned in ascending chronological order.
  const latestDesc = await ChatMessageModel.find(
    baseFilter,
    null,
    session ? { session } : undefined,
  )
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<ChatMessageRecord[]>()
    .exec();
  const hasMoreBefore = latestDesc.length > input.limit;
  const slicedDesc = hasMoreBefore ? latestDesc.slice(0, input.limit) : latestDesc;
  return {
    items: slicedDesc.reverse(),
    hasMoreBefore,
    hasMoreAfter: false,
  };
}

export async function listChatReadStatesForAssignmentLean(
  assignmentId: Types.ObjectId,
  session?: PersistenceSession,
): Promise<ChatReadStateRecord[]> {
  return ChatReadStateModel.find({ assignmentId }, null, session ? { session } : undefined)
    .lean<ChatReadStateRecord[]>()
    .exec();
}

export async function listChatReadStatesForUserAssignmentsLean(
  userId: Types.ObjectId,
  assignmentIds: readonly Types.ObjectId[],
  session?: PersistenceSession,
): Promise<ChatReadStateRecord[]> {
  if (assignmentIds.length === 0) {
    return [];
  }
  return ChatReadStateModel.find(
    {
      userId,
      assignmentId: { $in: [...assignmentIds] },
    },
    null,
    session ? { session } : undefined,
  )
    .lean<ChatReadStateRecord[]>()
    .exec();
}

export async function countUnreadChatMessagesForUser(
  params: {
    assignmentId: Types.ObjectId;
    userId: Types.ObjectId;
    retentionCutoff: Date;
    lastReadMessageAt: Date | null;
    lastReadMessageId: Types.ObjectId | null;
  },
  session?: PersistenceSession,
): Promise<number> {
  const baseFilter: Record<string, unknown> = {
    assignmentId: params.assignmentId,
    senderId: { $ne: params.userId },
    createdAt: { $gte: params.retentionCutoff },
  };

  if (params.lastReadMessageAt && params.lastReadMessageId) {
    const filter: Record<string, unknown> = {
      $and: [
        baseFilter,
        {
          $or: [
            { createdAt: { $gt: params.lastReadMessageAt } },
            {
              createdAt: params.lastReadMessageAt,
              _id: { $gt: params.lastReadMessageId },
            },
          ],
        },
      ],
    };
    return ChatMessageModel.countDocuments(filter, session ? { session } : undefined).exec();
  }

  return ChatMessageModel.countDocuments(baseFilter, session ? { session } : undefined).exec();
}

export interface UpsertMonotonicChatReadStateInput {
  assignmentId: Types.ObjectId;
  userId: Types.ObjectId;
  targetMessageId: Types.ObjectId;
  targetMessageCreatedAt: Date;
  purgeAt: Date | null;
}

export interface UpsertMonotonicChatReadStateResult {
  record: ChatReadStateRecord;
  updated: boolean;
}

export async function upsertMonotonicChatReadStateAtomic(
  input: UpsertMonotonicChatReadStateInput,
  session?: PersistenceSession,
): Promise<UpsertMonotonicChatReadStateResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const advanced = await ChatReadStateModel.findOneAndUpdate(
      {
        assignmentId: input.assignmentId,
        userId: input.userId,
        $or: [
          { lastReadMessageAt: null },
          { lastReadMessageAt: { $lt: input.targetMessageCreatedAt } },
          {
            lastReadMessageAt: input.targetMessageCreatedAt,
            lastReadMessageId: { $lt: input.targetMessageId },
          },
        ],
      },
      {
        $set: {
          lastReadMessageId: input.targetMessageId,
          lastReadMessageAt: input.targetMessageCreatedAt,
          purgeAt: input.purgeAt,
        },
      },
      {
        new: true,
        ...(session ? { session } : {}),
      },
    )
      .lean<ChatReadStateRecord>()
      .exec();

    if (advanced) {
      return {
        record: advanced,
        updated: true,
      };
    }

    const existing = await ChatReadStateModel.findOne(
      {
        assignmentId: input.assignmentId,
        userId: input.userId,
      },
      null,
      session ? { session } : undefined,
    )
      .lean<ChatReadStateRecord>()
      .exec();

    if (existing) {
      return {
        record: existing,
        updated: false,
      };
    }

    try {
      const [created] = await ChatReadStateModel.create(
        [
          {
            assignmentId: input.assignmentId,
            userId: input.userId,
            lastReadMessageId: input.targetMessageId,
            lastReadMessageAt: input.targetMessageCreatedAt,
            purgeAt: input.purgeAt,
          },
        ],
        session ? { session } : undefined,
      );
      if (!created) {
        throw new Error('Failed to create ChatReadState document.');
      }
      return {
        record: created.toObject() as ChatReadStateRecord,
        updated: true,
      };
    } catch (error: unknown) {
      if (!isMongoDuplicateKeyError(error)) {
        throw error;
      }
      // Concurrent insert landed first; loop once to either advance monotonically or return existing.
    }
  }

  throw new Error('Failed to settle monotonic ChatReadState update after retry.');
}
