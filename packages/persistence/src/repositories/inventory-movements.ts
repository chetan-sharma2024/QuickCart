import { Types } from 'mongoose';
import type { AuditActorType, InventoryMovementType } from '@quickcart/contracts';
import {
  InventoryMovementModel,
  type InventoryMovementAttrs,
} from '../models/InventoryMovementModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export type InventoryMovementRecord = InventoryMovementAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface InventoryMovementCursorPosition {
  occurredAtMs: number;
  id: Types.ObjectId;
}

export interface AppendInventoryMovementInput {
  productId: Types.ObjectId;
  orderId?: Types.ObjectId;
  reservationId?: Types.ObjectId;
  type: InventoryMovementType;
  onHandDelta: number;
  reservedDelta: number;
  onHandAfter: number;
  reservedAfter: number;
  operationKey: string;
  actorType: AuditActorType;
  actorId: Types.ObjectId | null;
  reason: string;
  occurredAt: Date;
}

export type AppendInventoryMovementResult =
  | { created: true; record: InventoryMovementRecord }
  | { created: false; deduplicated: true; record: InventoryMovementRecord };

export async function appendInventoryMovement(
  input: AppendInventoryMovementInput,
  session: PersistenceSession,
): Promise<AppendInventoryMovementResult> {
  try {
    const [created] = await InventoryMovementModel.create(
      [
        {
          productId: input.productId,
          ...(input.orderId ? { orderId: input.orderId } : {}),
          ...(input.reservationId ? { reservationId: input.reservationId } : {}),
          type: input.type,
          onHandDelta: input.onHandDelta,
          reservedDelta: input.reservedDelta,
          onHandAfter: input.onHandAfter,
          reservedAfter: input.reservedAfter,
          operationKey: input.operationKey,
          actorType: input.actorType,
          actorId: input.actorId,
          reason: input.reason.trim(),
          occurredAt: input.occurredAt,
        },
      ],
      { session },
    );

    if (!created) {
      throw new Error('Failed to append InventoryMovement record.');
    }
    return {
      created: true,
      record: created.toObject() as InventoryMovementRecord,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }

    const existing = await InventoryMovementModel.findOne(
      { operationKey: input.operationKey },
      null,
      { session },
    )
      .lean<InventoryMovementRecord>()
      .exec();

    if (!existing) {
      throw error;
    }
    return {
      created: false,
      deduplicated: true,
      record: existing,
    };
  }
}

export async function findInventoryMovementByIdLean(
  movementId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<InventoryMovementRecord | null> {
  const objectId = typeof movementId === 'string' ? new Types.ObjectId(movementId) : movementId;
  return InventoryMovementModel.findById(objectId, null, session ? { session } : undefined)
    .lean<InventoryMovementRecord>()
    .exec();
}

export interface ListInventoryMovementsInput {
  productId?: Types.ObjectId;
  type?: InventoryMovementType;
  startUtc?: Date;
  endUtc?: Date;
  limit: number;
  cursor?: InventoryMovementCursorPosition;
}

export interface ListInventoryMovementsResult {
  items: InventoryMovementRecord[];
  hasMore: boolean;
}

export async function listInventoryMovements(
  input: ListInventoryMovementsInput,
): Promise<ListInventoryMovementsResult> {
  const clauses: Array<Record<string, unknown>> = [];

  if (input.productId) {
    clauses.push({ productId: input.productId });
  }
  if (input.type) {
    clauses.push({ type: input.type });
  }
  if (input.startUtc || input.endUtc) {
    const range: Record<string, Date> = {};
    if (input.startUtc) {
      range.$gte = input.startUtc;
    }
    if (input.endUtc) {
      range.$lt = input.endUtc;
    }
    clauses.push({ occurredAt: range });
  }
  if (input.cursor) {
    const cursorDate = new Date(input.cursor.occurredAtMs);
    clauses.push({
      $or: [
        { occurredAt: { $lt: cursorDate } },
        { occurredAt: cursorDate, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter = clauses.length > 0 ? { $and: clauses } : {};
  const rows = await InventoryMovementModel.find(filter)
    .sort({ occurredAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<InventoryMovementRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}
