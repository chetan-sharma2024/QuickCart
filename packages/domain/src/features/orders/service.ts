import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  AdminOrderCancelInputSchema,
  AdminOrderVersionActionInputSchema,
  AdminOrdersQuerySchema,
  CustomerOrderCancelInputSchema,
  IdempotencyKeySchema,
  ObjectIdSchema,
  OrderCommandResultDtoSchema,
  computeOrderCommandPayloadHash,
  type AdminOrderCancelInput,
  type AdminOrderDetailBundleDto,
  type AdminOrderSummaryDto,
  type AssignmentSummaryDto,
  type CorrelationId,
  type CustomerOrderCancelInput,
  type OrderCommandResultDto,
  type OrderOperationCommandName,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  appendInventoryMovement,
  appendOrderStatusHistory,
  cancelOrderAtomic,
  commitGroceryItemReservedAtomic,
  commitActiveReservationAtomic,
  confirmCodOrderAtomic,
  enqueueEventOutbox,
  enqueueOperationJob,
  findAuditLogByOperationKey,
  findInventoryReservationByOrderId,
  findLatestPaymentAttemptForOrder,
  findOrderByIdForCustomerLean,
  findOrderByIdLean,
  findPaymentAttemptByIdLean,
  findPaymentAttemptsByOrderId,
  findPrimaryPaidAttemptForOrder,
  findRefundsByOrderId,
  findUserByIdLean,
  findUsersByIdsMap,
  isMongoDuplicateKeyError,
  listAdminOrders,
  listOrderStatusHistoryForOrder,
  releaseActiveReservationOnCancelAtomic,
  releaseGroceryItemReservedAtomic,
  returnGroceryItemOnHandAtomic,
  supersedeOpenPaymentAttemptsForOrderAtomic,
  transitionOrderPreparationStatusAtomic,
  upsertFullRefundObligationAtomic,
  withTransaction,
  type OrderRecord,
  type PersistenceSession,
  type RefundRecord,
  type UserRecord,
} from '@quickcart/persistence';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import { convertCalendarDateRangeToUtcBounds } from '../catalog/rules.js';
import {
  computeOrderFilterDigest,
  decodeOrderCursor,
  encodeOrderCursor,
} from '../checkout/cursor.js';
import { RESERVATION_EXPIRY_REASON } from '../checkout/rules.js';
import {
  cancelActiveDispatchForOrderInTx,
  listOrderAssignmentsSummaryForOrderDetail,
} from '../dispatch/service.js';
import { createPersistentNotificationWithOutbox } from '../notifications/service.js';
import {
  toAdminOrderDetailBundleDto,
  toAdminOrderSummaryDto,
  toOrderCommandResultDto,
} from './dto.js';
import { OrderOperationsDomainError } from './errors.js';
import {
  DEFAULT_CUSTOMER_CANCEL_REASON,
  evaluateAdminCancelRule,
  evaluateConfirmCodOrderRule,
  evaluateCustomerCancelRule,
  evaluatePrepareOrderRule,
  evaluateReadyOrderRule,
  hasCourierAssignmentLock,
  resolveCancellationStockAction,
} from './rules.js';

export interface OrderOperationsCommandContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  now?: Date;
}

export type OrderDispatchCancellationHook = (input: {
  order: OrderRecord;
  actorId: Types.ObjectId;
  actorRole: 'admin' | 'customer';
  reason: string;
  now: Date;
  session: PersistenceSession;
}) => Promise<AssignmentSummaryDto | undefined>;

export interface OrderOperationsCommandHooks {
  beforeTransactionCommit?: () => Promise<void>;
  dispatchCancelHook?: OrderDispatchCancellationHook;
}

function shortDigest(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 24);
}

function assertValidIdempotencyKey(rawKey: string | null | undefined): string {
  const parsed = IdempotencyKeySchema.safeParse(rawKey);
  if (!parsed.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'A valid Idempotency-Key header (16 to 128 characters) is required.',
      details: [
        {
          field: 'Idempotency-Key',
          code: 'IDEMPOTENCY_KEY_REQUIRED',
          message: 'Provide a stable Idempotency-Key header for safe command retries.',
        },
      ],
    });
  }
  return parsed.data;
}

async function assertActiveCustomerForOrders(
  customerId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(customerId);
  if (!parsed.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new OrderOperationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new OrderOperationsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is suspended.',
    });
  }
  if (actor.role !== 'customer' || actor.status !== 'Active') {
    throw new OrderOperationsDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active customer access is required.',
    });
  }
  return actor;
}

async function assertActiveAdminForOrders(
  adminId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(adminId);
  if (!parsed.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new OrderOperationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new OrderOperationsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new OrderOperationsDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }
  return actor;
}

function buildCommandOperationKey(
  commandSlug: string,
  orderId: Types.ObjectId,
  actorId: Types.ObjectId,
  idempotencyKey: string,
): string {
  return `order-cmd:${commandSlug}:${orderId.toHexString()}:${shortDigest(`${actorId.toHexString()}:${idempotencyKey}`)}`;
}

async function tryReplayFromAuditLog(
  operationKey: string,
  requestHash: string,
  session?: PersistenceSession,
): Promise<OrderCommandResultDto | null> {
  const existing = await findAuditLogByOperationKey(operationKey, session);
  if (!existing) {
    return null;
  }
  const after = existing.after ?? {};
  if (after.requestHash !== requestHash) {
    throw new OrderOperationsDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different request parameters.',
    });
  }
  const parsed = OrderCommandResultDtoSchema.safeParse(after.result);
  if (!parsed.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Stored command replay payload is invalid.',
    });
  }
  return parsed.data;
}

function throwVersionConflict(expectedVersion: number, actualVersion: number): never {
  throw new OrderOperationsDomainError({
    httpStatus: 409,
    code: 'VERSION_CONFLICT',
    currentVersion: actualVersion,
    message: `Order version mismatch (expected ${expectedVersion}, current is ${actualVersion}). Refresh the order before retrying.`,
    details: [
      {
        field: 'expectedVersion',
        code: 'VERSION_CONFLICT',
        message: `Expected version ${expectedVersion}, current version is ${actualVersion}.`,
      },
    ],
  });
}

function throwValidationIssues(
  code: 'VALIDATION_ERROR' | 'FILTER_INVALID',
  message: string,
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  throw new OrderOperationsDomainError({
    httpStatus: 400,
    code,
    message,
    details: issues.slice(0, 10).map((issue) => ({
      ...(issue.path.length > 0 ? { field: issue.path.map(String).join('.') } : {}),
      code,
      message: issue.message,
    })),
  });
}

// ---------------------------------------------------------------------------
// API-041 GET /api/admin/orders
// ---------------------------------------------------------------------------

export async function listAdminOrdersService(
  adminId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: AdminOrderSummaryDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForOrders(adminId);

  const parsed = AdminOrdersQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throwValidationIssues(
      'FILTER_INVALID',
      'Admin order query filters are invalid.',
      parsed.error.issues,
    );
  }

  const query = parsed.data;
  const { timeZone } = await resolveStoreDisplayConfig();

  let startUtc: Date | undefined;
  let endUtc: Date | undefined;
  try {
    const range = convertCalendarDateRangeToUtcBounds(query.from, query.to, timeZone);
    startUtc = range.startUtc;
    endUtc = range.endUtc;
  } catch (error: unknown) {
    throw new OrderOperationsDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: error instanceof Error ? error.message : 'Date filter range is invalid.',
      details: [
        {
          field: 'from',
          code: 'FILTER_INVALID',
          message: error instanceof Error ? error.message : 'Invalid calendar date range.',
        },
      ],
    });
  }

  const filterDigest = computeOrderFilterDigest({
    q: query.q ?? '',
    customerId: query.customerId ?? '',
    courierId: query.courierId ?? '',
    orderStatus: query.orderStatus ?? '',
    paymentStatus: query.paymentStatus ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
    limit: query.limit,
  });

  let cursorPos: ReturnType<typeof decodeOrderCursor> | undefined;
  if (query.cursor) {
    try {
      cursorPos = decodeOrderCursor(query.cursor, filterDigest);
    } catch {
      throw new OrderOperationsDomainError({
        httpStatus: 400,
        code: 'FILTER_INVALID',
        message: 'Pagination cursor is invalid or does not match active order filters.',
        details: [
          {
            field: 'cursor',
            code: 'CURSOR_INVALID',
            message: 'Reload the first page of orders without the stale cursor.',
          },
        ],
      });
    }
  }

  const result = await listAdminOrders({
    ...(query.q ? { q: query.q } : {}),
    ...(query.customerId ? { customerId: new Types.ObjectId(query.customerId) } : {}),
    ...(query.courierId ? { courierId: new Types.ObjectId(query.courierId) } : {}),
    ...(query.orderStatus ? { orderStatus: query.orderStatus } : {}),
    ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
    ...(startUtc ? { startUtc } : {}),
    ...(endUtc ? { endUtc } : {}),
    limit: query.limit,
    ...(cursorPos ? { cursor: cursorPos } : {}),
  });

  const userIdsToLoad: Types.ObjectId[] = [];
  for (const order of result.items) {
    userIdsToLoad.push(order.customerId);
    if (order.deliveryPartnerId) {
      userIdsToLoad.push(order.deliveryPartnerId);
    }
  }
  const usersById = await findUsersByIdsMap(userIdsToLoad);

  const items = result.items.map((order) => {
    const customer = usersById.get(order.customerId.toHexString());
    const courier = order.deliveryPartnerId
      ? usersById.get(order.deliveryPartnerId.toHexString())
      : undefined;
    return toAdminOrderSummaryDto(order, {
      customerEmail: customer?.email ?? null,
      courierName: courier?.name ?? null,
    });
  });

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeOrderCursor({ createdAt: last.createdAt, id: last._id }, filterDigest)
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

// ---------------------------------------------------------------------------
// API-042 GET /api/admin/orders/:id
// ---------------------------------------------------------------------------

export async function getAdminOrderDetailService(
  adminId: string,
  rawOrderId: string,
  options: { now?: Date } = {},
): Promise<AdminOrderDetailBundleDto> {
  await assertActiveAdminForOrders(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const order = await findOrderByIdLean(parsedOrderId.data);
  if (!order) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const [reservation, paymentAttempts, refunds, timeline, assignments, courier] = await Promise.all(
    [
      findInventoryReservationByOrderId(order._id),
      findPaymentAttemptsByOrderId(order._id),
      findRefundsByOrderId(order._id),
      listOrderStatusHistoryForOrder(order._id),
      listOrderAssignmentsSummaryForOrderDetail(order._id),
      order.deliveryPartnerId ? findUserByIdLean(order.deliveryPartnerId) : Promise.resolve(null),
    ],
  );

  const primaryPaymentId = order.primaryPaymentAttemptId;
  const primaryOrLatestAttempt =
    (primaryPaymentId
      ? paymentAttempts.find((attempt) => attempt._id.equals(primaryPaymentId))
      : undefined) ??
    paymentAttempts.find((attempt) => attempt._id.equals(order.paymentAttemptId)) ??
    paymentAttempts[0] ??
    (await findPaymentAttemptByIdLean(order.paymentAttemptId));

  if (!reservation || !primaryOrLatestAttempt || timeline.length === 0) {
    throw new OrderOperationsDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Order operational records are incomplete.',
    });
  }

  return toAdminOrderDetailBundleDto({
    order,
    reservation,
    paymentAttempt: primaryOrLatestAttempt,
    timeline,
    payments: paymentAttempts,
    refunds,
    assignments,
    courierName: courier?.name ?? null,
    ...(options.now ? { now: options.now } : {}),
  });
}

// ---------------------------------------------------------------------------
// API-043 POST /api/admin/orders/:id/actions/confirm (COD Only)
// ---------------------------------------------------------------------------

export async function confirmAdminOrderService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: OrderOperationsCommandContext,
  hooks?: OrderOperationsCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const admin = await assertActiveAdminForOrders(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminOrderVersionActionInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Confirm order payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const commandName: OrderOperationCommandName = 'admin.confirm';
  const requestHash = await computeOrderCommandPayloadHash(
    commandName,
    initialOrder._id.toHexString(),
    {
      expectedVersion: input.expectedVersion,
    },
  );
  const operationKey = buildCommandOperationKey(
    'confirm',
    initialOrder._id,
    admin._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayFromAuditLog(operationKey, requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayFromAuditLog(operationKey, requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txOrder, txReservation] = await Promise.all([
        findOrderByIdLean(initialOrder._id, session),
        findInventoryReservationByOrderId(initialOrder._id, session),
      ]);

      if (!txOrder || !txReservation) {
        throw new OrderOperationsDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      if (
        txOrder.paymentMethod === 'cod' &&
        txReservation.status !== 'Committed' &&
        (txReservation.status === 'Expired' ||
          (txReservation.status === 'Released' &&
            txOrder.cancellationReason === RESERVATION_EXPIRY_REASON) ||
          now.getTime() > txReservation.expiresAt.getTime())
      ) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: 'RESERVATION_EXPIRED',
          currentVersion: txOrder.version,
          message:
            'Inventory reservation expired before COD confirmation; this order can no longer be confirmed.',
        });
      }

      if (txOrder.version !== input.expectedVersion) {
        throwVersionConflict(input.expectedVersion, txOrder.version);
      }

      const evaluation = evaluateConfirmCodOrderRule({
        order: txOrder,
        reservationStatus: txReservation.status,
        reservationExpiresAt: txReservation.expiresAt,
        now,
      });
      if (!evaluation.allowed) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: evaluation.code,
          currentVersion: txOrder.version,
          message: evaluation.message,
        });
      }

      const committedReservation = await commitActiveReservationAtomic(
        txReservation._id,
        now,
        session,
      );
      if (!committedReservation) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: 'RESERVATION_EXPIRED',
          currentVersion: txOrder.version,
          message: 'Reservation expired or was modified concurrently during COD confirmation.',
        });
      }

      const sortedItems = [...committedReservation.items].sort((a, b) =>
        a.productId.toHexString().localeCompare(b.productId.toHexString()),
      );

      for (const item of sortedItems) {
        const commitRes = await commitGroceryItemReservedAtomic({
          productId: item.productId,
          quantity: item.quantity,
          session,
        });
        if (!commitRes.committed) {
          throw new OrderOperationsDomainError({
            httpStatus: 409,
            code: 'STOCK_CONFLICT',
            message: `Cannot commit reserved stock for product ${item.productId.toHexString()}: ${commitRes.reason}.`,
          });
        }

        await appendInventoryMovement(
          {
            productId: item.productId,
            orderId: txOrder._id,
            reservationId: committedReservation._id,
            type: 'Commit',
            onHandDelta: -item.quantity,
            reservedDelta: -item.quantity,
            onHandAfter: commitRes.item.onHand,
            reservedAfter: commitRes.item.reserved,
            operationKey: `commit:${txOrder._id.toHexString()}:${committedReservation._id.toHexString()}:${item.productId.toHexString()}`,
            actorType: 'User',
            actorId: admin._id,
            reason: `COD order ${txOrder.orderNumber} confirmed by admin`,
            occurredAt: now,
          },
          session,
        );
      }

      const updatedOrder = await confirmCodOrderAtomic({
        orderId: txOrder._id,
        expectedVersion: input.expectedVersion,
        now,
        session,
      });
      if (!updatedOrder) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order version or state changed concurrently during COD confirmation.',
        });
      }

      const reason = `COD order confirmed by admin ${admin.name}`;
      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: txOrder.orderStatus,
          toStatus: 'Confirmed',
          actorType: 'User',
          actorId: admin._id,
          reason,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:confirm:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({ order: updatedOrder });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: admin._id.toHexString(),
          action: 'order.confirmed',
          entityType: 'Order',
          entityId: updatedOrder._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            version: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            orderStatus: updatedOrder.orderStatus,
            version: updatedOrder.version,
          },
          reason,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-confirmed:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.confirmed',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'user',
            userIds: [updatedOrder.customerId.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            paymentStatus: updatedOrder.paymentStatus,
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.confirmed',
          title: `Order ${updatedOrder.orderNumber} confirmed`,
          body: `Your cash on delivery order ${updatedOrder.orderNumber} has been confirmed.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-confirmed:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayFromAuditLog(operationKey, requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('COD order confirmation completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-044 / API-045 Shared Preparation Transition Helper
// ---------------------------------------------------------------------------

async function executeAdminPreparationTransition(params: {
  adminId: string;
  rawOrderId: string;
  rawInput: unknown;
  command: 'admin.prepare' | 'admin.ready';
  commandSlug: 'prepare' | 'ready';
  fromStatus: 'Confirmed' | 'Preparing';
  toStatus: 'Preparing' | 'ReadyForPickup';
  ctx: OrderOperationsCommandContext;
  hooks?: OrderOperationsCommandHooks;
}): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(params.ctx.idempotencyKey);
  const admin = await assertActiveAdminForOrders(params.adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(params.rawOrderId);
  if (!parsedOrderId.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminOrderVersionActionInputSchema.safeParse(params.rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Order transition payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeOrderCommandPayloadHash(
    params.command,
    initialOrder._id.toHexString(),
    { expectedVersion: input.expectedVersion },
  );
  const operationKey = buildCommandOperationKey(
    params.commandSlug,
    initialOrder._id,
    admin._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayFromAuditLog(operationKey, requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = params.ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayFromAuditLog(operationKey, requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const txOrder = await findOrderByIdLean(initialOrder._id, session);
      if (!txOrder) {
        throw new OrderOperationsDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      if (txOrder.version !== input.expectedVersion) {
        throwVersionConflict(input.expectedVersion, txOrder.version);
      }

      const evaluation =
        params.command === 'admin.prepare'
          ? evaluatePrepareOrderRule(txOrder)
          : evaluateReadyOrderRule(txOrder);
      if (!evaluation.allowed) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: evaluation.code,
          currentVersion: txOrder.version,
          message: evaluation.message,
        });
      }

      const updatedOrder = await transitionOrderPreparationStatusAtomic({
        orderId: txOrder._id,
        expectedVersion: input.expectedVersion,
        fromStatus: params.fromStatus,
        toStatus: params.toStatus,
        now,
        session,
      });
      if (!updatedOrder) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order version or state changed concurrently.',
        });
      }

      const reason =
        params.toStatus === 'Preparing'
          ? `Order preparation started by admin ${admin.name}`
          : `Order packed and marked ReadyForPickup by admin ${admin.name}`;

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: txOrder.orderStatus,
          toStatus: params.toStatus,
          actorType: 'User',
          actorId: admin._id,
          reason,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:${params.commandSlug}:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({ order: updatedOrder });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: admin._id.toHexString(),
          action: params.toStatus === 'Preparing' ? 'order.preparing' : 'order.ready_for_pickup',
          entityType: 'Order',
          entityId: updatedOrder._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            version: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            orderStatus: updatedOrder.orderStatus,
            version: updatedOrder.version,
          },
          reason,
          correlationId: params.ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-${params.commandSlug}:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType:
            params.toStatus === 'Preparing' ? 'orders.preparing' : 'orders.ready_for_pickup',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'user',
            userIds: [updatedOrder.customerId.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            paymentStatus: updatedOrder.paymentStatus,
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: params.toStatus === 'Preparing' ? 'orders.preparing' : 'orders.ready_for_pickup',
          title:
            params.toStatus === 'Preparing'
              ? `Order ${updatedOrder.orderNumber} is being prepared`
              : `Order ${updatedOrder.orderNumber} is ready for pickup`,
          body:
            params.toStatus === 'Preparing'
              ? `The store has started packing your order ${updatedOrder.orderNumber}.`
              : `Your order ${updatedOrder.orderNumber} is packed and waiting for courier pickup.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-${params.commandSlug}:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await params.hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayFromAuditLog(operationKey, requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Order transition completed without output.');
  }
  return output;
}

export async function prepareAdminOrderService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: OrderOperationsCommandContext,
  hooks?: OrderOperationsCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  return executeAdminPreparationTransition({
    adminId,
    rawOrderId,
    rawInput,
    command: 'admin.prepare',
    commandSlug: 'prepare',
    fromStatus: 'Confirmed',
    toStatus: 'Preparing',
    ctx,
    ...(hooks ? { hooks } : {}),
  });
}

export async function readyAdminOrderService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: OrderOperationsCommandContext,
  hooks?: OrderOperationsCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  return executeAdminPreparationTransition({
    adminId,
    rawOrderId,
    rawInput,
    command: 'admin.ready',
    commandSlug: 'ready',
    fromStatus: 'Preparing',
    toStatus: 'ReadyForPickup',
    ctx,
    ...(hooks ? { hooks } : {}),
  });
}

// ---------------------------------------------------------------------------
// API-037 & API-048 Shared Atomic Order Cancellation Core
// ---------------------------------------------------------------------------

async function executeAtomicOrderCancellation(params: {
  actor: UserRecord;
  actorRole: 'customer' | 'admin';
  initialOrder: OrderRecord;
  expectedVersion: number;
  reason: string;
  idempotencyKey: string;
  requestHash: string;
  ctx: OrderOperationsCommandContext;
  hooks?: OrderOperationsCommandHooks;
}): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const commandSlug = params.actorRole === 'customer' ? 'cust-cancel' : 'admin-cancel';
  const operationKey = buildCommandOperationKey(
    commandSlug,
    params.initialOrder._id,
    params.actor._id,
    params.idempotencyKey,
  );

  const preReplay = await tryReplayFromAuditLog(operationKey, params.requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = params.ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayFromAuditLog(operationKey, params.requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const txOrder =
        params.actorRole === 'customer'
          ? await findOrderByIdForCustomerLean(params.initialOrder._id, params.actor._id, session)
          : await findOrderByIdLean(params.initialOrder._id, session);

      if (!txOrder) {
        throw new OrderOperationsDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      if (txOrder.version !== params.expectedVersion) {
        throwVersionConflict(params.expectedVersion, txOrder.version);
      }

      const evaluation =
        params.actorRole === 'customer'
          ? evaluateCustomerCancelRule(txOrder)
          : evaluateAdminCancelRule(txOrder);

      if (!evaluation.allowed) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: evaluation.code,
          currentVersion: txOrder.version,
          message: evaluation.message,
        });
      }

      let cancelledAssignment: AssignmentSummaryDto | undefined;
      if (hasCourierAssignmentLock(txOrder)) {
        const dispatchCancel =
          params.hooks?.dispatchCancelHook ??
          (params.actorRole === 'admin' ? cancelActiveDispatchForOrderInTx : undefined);
        if (dispatchCancel) {
          cancelledAssignment = await dispatchCancel({
            order: txOrder,
            actorId: params.actor._id,
            actorRole: params.actorRole,
            reason: params.reason,
            now,
            session,
          });
        } else {
          throw new OrderOperationsDomainError({
            httpStatus: 409,
            code:
              params.actorRole === 'customer' ? 'CANCELLATION_NOT_ALLOWED' : 'INVALID_TRANSITION',
            currentVersion: txOrder.version,
            message:
              'Order holds an active dispatch assignment and requires Stage 11 dispatch cancellation handling.',
          });
        }
      }

      // 1. Reverse stock strictly according to authoritative reservation state
      const txReservation = await findInventoryReservationByOrderId(txOrder._id, session);
      const stockAction = resolveCancellationStockAction(txReservation?.status);

      if (txReservation && stockAction === 'release_reserved') {
        const releasedReservation = await releaseActiveReservationOnCancelAtomic({
          reservationId: txReservation._id,
          now,
          releaseReason: params.reason,
          session,
        });
        if (!releasedReservation) {
          throw new OrderOperationsDomainError({
            httpStatus: 409,
            code: 'VERSION_CONFLICT',
            message: 'Inventory reservation state changed concurrently during cancellation.',
          });
        }

        const sortedItems = [...releasedReservation.items].sort((a, b) =>
          a.productId.toHexString().localeCompare(b.productId.toHexString()),
        );

        for (const item of sortedItems) {
          const releaseRes = await releaseGroceryItemReservedAtomic({
            productId: item.productId,
            quantity: item.quantity,
            session,
          });
          if (!releaseRes.released) {
            throw new Error(
              `Failed to release reserved stock for ${item.productId.toHexString()}: ${releaseRes.reason}`,
            );
          }

          await appendInventoryMovement(
            {
              productId: item.productId,
              orderId: txOrder._id,
              reservationId: releasedReservation._id,
              type: 'Release',
              onHandDelta: 0,
              reservedDelta: -item.quantity,
              onHandAfter: releaseRes.item.onHand,
              reservedAfter: releaseRes.item.reserved,
              operationKey: `cancel-release:${txOrder._id.toHexString()}:${releasedReservation._id.toHexString()}:${item.productId.toHexString()}`,
              actorType: 'User',
              actorId: params.actor._id,
              reason: params.reason,
              occurredAt: now,
            },
            session,
          );
        }
      } else if (txReservation && stockAction === 'return_on_hand') {
        const sortedItems = [...txReservation.items].sort((a, b) =>
          a.productId.toHexString().localeCompare(b.productId.toHexString()),
        );

        for (const item of sortedItems) {
          const returnRes = await returnGroceryItemOnHandAtomic({
            productId: item.productId,
            quantity: item.quantity,
            actorId: params.actor._id,
            session,
          });
          if (!returnRes.returned) {
            throw new Error(
              `Failed to return committed stock for product ${item.productId.toHexString()}: ${returnRes.reason}`,
            );
          }

          await appendInventoryMovement(
            {
              productId: item.productId,
              orderId: txOrder._id,
              reservationId: txReservation._id,
              type: 'Return',
              onHandDelta: item.quantity,
              reservedDelta: 0,
              onHandAfter: returnRes.item.onHand,
              reservedAfter: returnRes.item.reserved,
              operationKey: `cancel-return:${txOrder._id.toHexString()}:${txReservation._id.toHexString()}:${item.productId.toHexString()}`,
              actorType: 'User',
              actorId: params.actor._id,
              reason: params.reason,
              occurredAt: now,
            },
            session,
          );
        }
      }

      // 2. Supersede open payment attempts cleanly
      await supersedeOpenPaymentAttemptsForOrderAtomic({
        orderId: txOrder._id,
        now,
        session,
      });

      // 3. Create durable refund obligation + RefundSubmit job if order has verified settled Stripe payment
      let createdRefund: RefundRecord | null = null;
      let targetPaymentStatus: 'RefundPending' | null = null;

      if (txOrder.paymentMethod === 'stripe') {
        const primaryAttempt =
          (txOrder.primaryPaymentAttemptId
            ? await findPaymentAttemptByIdLean(txOrder.primaryPaymentAttemptId, session)
            : null) ?? (await findPrimaryPaidAttemptForOrder(txOrder._id, session));

        const paidAttempt =
          primaryAttempt && primaryAttempt.status === 'Paid'
            ? primaryAttempt
            : txOrder.paymentStatus === 'Paid'
              ? await findLatestPaymentAttemptForOrder(txOrder._id, session)
              : null;

        if (paidAttempt && paidAttempt.status === 'Paid') {
          const refundRes = await upsertFullRefundObligationAtomic(
            {
              orderId: txOrder._id,
              paymentAttemptId: paidAttempt._id,
              customerId: txOrder.customerId,
              reasonType: 'Cancellation',
              reason: params.reason,
              amountMinor: paidAttempt.settledAmountMinor ?? txOrder.pricing.totalMinor,
              currency: paidAttempt.currency,
              initiatedBy: params.actor._id,
            },
            session,
          );
          createdRefund = refundRes.record;
          targetPaymentStatus = 'RefundPending';

          await enqueueOperationJob(
            {
              jobType: 'RefundSubmit',
              operationKey: `refund-submit:${createdRefund._id.toHexString()}:v${createdRefund.providerOperationVersion}`,
              aggregateType: 'Refund',
              aggregateId: createdRefund._id.toHexString(),
              payload: {
                refundId: createdRefund._id.toHexString(),
                orderId: txOrder._id.toHexString(),
                paymentAttemptId: paidAttempt._id.toHexString(),
                providerIdempotencyKey: createdRefund.providerIdempotencyKey,
                providerOperationVersion: createdRefund.providerOperationVersion,
              },
            },
            session,
          );
        }
      }

      // 4. Transition Order atomically
      const updatedOrder = await cancelOrderAtomic({
        orderId: txOrder._id,
        expectedVersion: params.expectedVersion,
        allowedFromStatuses:
          params.actorRole === 'customer'
            ? ['Pending', 'Confirmed', 'Preparing', 'ReadyForPickup']
            : ['Pending', 'Confirmed', 'Preparing', 'ReadyForPickup', 'Assigned'],
        reason: params.reason,
        actorId: params.actor._id,
        now,
        targetPaymentStatus,
        requireUnassigned: params.actorRole === 'customer',
        clearAssignment: Boolean(cancelledAssignment),
        session,
      });

      if (!updatedOrder) {
        throw new OrderOperationsDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state or version changed concurrently during cancellation.',
        });
      }

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: txOrder.orderStatus,
          toStatus: 'Cancelled',
          actorType: 'User',
          actorId: params.actor._id,
          reason: params.reason,
          assignmentId: txOrder.currentAssignmentId ?? null,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:cancel:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        ...(cancelledAssignment ? { assignment: cancelledAssignment } : {}),
        ...(createdRefund ? { refund: createdRefund } : {}),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: params.actor._id.toHexString(),
          action:
            params.actorRole === 'customer'
              ? 'order.cancelled_by_customer'
              : 'order.cancelled_by_admin',
          entityType: 'Order',
          entityId: updatedOrder._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            paymentStatus: txOrder.paymentStatus,
            reservationStatus: txReservation?.status ?? null,
            version: txOrder.version,
          },
          after: {
            requestHash: params.requestHash,
            result: commandResult,
            orderStatus: updatedOrder.orderStatus,
            paymentStatus: updatedOrder.paymentStatus,
            refundId: createdRefund?._id.toHexString() ?? null,
            version: updatedOrder.version,
          },
          reason: params.reason,
          correlationId: params.ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-cancelled:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.cancelled',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'user',
            userIds: [updatedOrder.customerId.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            paymentStatus: updatedOrder.paymentStatus,
            refundId: createdRefund?._id.toHexString() ?? null,
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.cancelled',
          title: `Order ${updatedOrder.orderNumber} cancelled`,
          body: `Your order ${updatedOrder.orderNumber} has been cancelled.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-cancelled:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      if (createdRefund) {
        await createPersistentNotificationWithOutbox(
          {
            userId: updatedOrder.customerId,
            type: 'payments.refund_queued',
            title: `Refund queued for ${updatedOrder.orderNumber}`,
            body: `A full refund has been queued for cancelled order ${updatedOrder.orderNumber}.`,
            resourceType: 'Refund',
            resourceId: createdRefund._id,
            eventId: `refund-queued:${createdRefund._id.toHexString()}:v1`,
          },
          session,
        );
      }

      await params.hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayFromAuditLog(operationKey, params.requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Order cancellation completed without output.');
  }
  return output;
}

/**
 * API-037 POST /api/orders/:id/cancel
 */
export async function cancelCustomerOrderService(
  customerId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: OrderOperationsCommandContext,
  hooks?: OrderOperationsCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const customer = await assertActiveCustomerForOrders(customerId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = CustomerOrderCancelInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Customer cancellation payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input: CustomerOrderCancelInput = parsedInput.data;

  const initialOrder = await findOrderByIdForCustomerLean(parsedOrderId.data, customer._id);
  if (!initialOrder) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeOrderCommandPayloadHash(
    'customer.cancel',
    initialOrder._id.toHexString(),
    {
      expectedVersion: input.expectedVersion,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
    },
  );

  return executeAtomicOrderCancellation({
    actor: customer,
    actorRole: 'customer',
    initialOrder,
    expectedVersion: input.expectedVersion,
    reason: input.reason?.trim() || DEFAULT_CUSTOMER_CANCEL_REASON,
    idempotencyKey,
    requestHash,
    ctx,
    ...(hooks ? { hooks } : {}),
  });
}

/**
 * API-048 POST /api/admin/orders/:id/actions/cancel
 */
export async function cancelAdminOrderService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: OrderOperationsCommandContext,
  hooks?: OrderOperationsCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const admin = await assertActiveAdminForOrders(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminOrderCancelInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Admin cancellation payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input: AdminOrderCancelInput = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new OrderOperationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeOrderCommandPayloadHash(
    'admin.cancel',
    initialOrder._id.toHexString(),
    {
      expectedVersion: input.expectedVersion,
      reason: input.reason,
    },
  );

  return executeAtomicOrderCancellation({
    actor: admin,
    actorRole: 'admin',
    initialOrder,
    expectedVersion: input.expectedVersion,
    reason: input.reason.trim(),
    idempotencyKey,
    requestHash,
    ctx,
    ...(hooks ? { hooks } : {}),
  });
}
