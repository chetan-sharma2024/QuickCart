import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  ObjectIdSchema,
  type AdminRefundRequestsListDto,
  type AdminRefundRequestsQuery,
  type ApproveRefundRequestInput,
  type CorrelationId,
  type CreateRefundRequestInput,
  type CustomerOrderRefundContextDto,
  type RefundRequestDto,
  type RejectRefundRequestInput,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  countRefundRequestsByStatus,
  createRefundRequestRecord,
  findActiveRefundRequestForOrderLean,
  findOrderByIdForCustomerLean,
  findOrderByIdLean,
  findOrdersMapByIds,
  findPrimaryPaidAttemptForOrder,
  findRefundByPaymentAttemptIdLean,
  findRefundRequestByIdLean,
  findUserByIdLean,
  isMongoDuplicateKeyError,
  listAdminRefundRequestsLean,
  listRefundRequestsByOrderIdLean,
  sumRefundedAmountForOrder,
  transitionRefundRequestWithVersion,
  withTransaction,
  OrderModel,
  RefundModel,
  type OrderRecord,
  type RefundRequestRecord,
} from '@quickcart/persistence';
import { createPersistentNotificationWithOutbox, notifyActiveAdminsWithOutbox } from '../notifications/index.js';
import { verifySignedUploadRef } from '../media/signing.js';
import { MediaDomainError } from '../media/errors.js';
import { RefundRequestDomainError } from './errors.js';
import {
  canTransitionRefundRequestStatus,
  computeServerRequestedRefundAmount,
  evaluateRefundRequestEligibilityPure,
} from './rules.js';

export interface RefundRequestServiceContext {
  correlationId: CorrelationId;
  uploadRefHmacKey?: string;
  now?: Date;
}

export interface StripeRefundAdapter {
  createRefund(input: {
    paymentIntentId?: string | null;
    chargeId?: string | null;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    reason: string;
  }): Promise<{ refundId: string }>;
}

function toOrderSnapshotDto(
  order: OrderRecord,
  alreadyRefundedMinor: number,
) {
  const orderTotalMinor = order.pricing.totalMinor;
  return {
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    orderTotalMinor,
    originalSubtotalMinor: order.pricing.originalSubtotalMinor ?? null,
    productDiscountMinor: order.pricing.productDiscountMinor ?? null,
    globalOfferName: order.pricing.globalOfferName ?? null,
    globalDiscountMinor: order.pricing.globalDiscountMinor ?? null,
    couponCode: order.pricing.couponCode ?? null,
    couponDiscountMinor: order.pricing.couponDiscountMinor ?? null,
    totalDiscountMinor: order.pricing.totalDiscountMinor ?? null,
    alreadyRefundedMinor,
    remainingRefundableMinor: Math.max(0, orderTotalMinor - alreadyRefundedMinor),
  };
}

export function toRefundRequestDto(
  record: RefundRequestRecord,
  order?: OrderRecord,
  alreadyRefundedMinor = 0,
): RefundRequestDto {
  return {
    id: record._id.toHexString(),
    orderId: record.orderId.toHexString(),
    orderNumber: record.orderNumber,
    userId: record.userId.toHexString(),
    customerName: record.customerName,
    customerEmail: record.customerEmail ?? null,
    paymentMethod: record.paymentMethod,
    isFullOrder: record.isFullOrder,
    items: record.items.map((item) => ({
      productId: item.productId.toHexString(),
      title: item.title,
      quantity: item.quantity,
      priceSnapshotMinor: item.priceSnapshotMinor,
      lineTotalMinor: item.lineTotalMinor,
    })),
    reason: record.reason,
    note: record.note,
    evidenceImages: record.evidenceImages.map((img) => ({
      imageUrl: img.imageUrl,
      imagePublicId: img.imagePublicId,
    })),
    currency: record.currency,
    orderTotalMinor: record.orderTotalMinor,
    requestedAmountMinor: record.requestedAmountMinor,
    approvedAmountMinor: record.approvedAmountMinor ?? null,
    status: record.status,
    adminNote: record.adminNote ?? null,
    reviewedBy: record.reviewedBy ? record.reviewedBy.toHexString() : null,
    reviewedAt: record.reviewedAt ? record.reviewedAt.toISOString() : null,
    refundedAt: record.refundedAt ? record.refundedAt.toISOString() : null,
    ledgerEntryId: record.ledgerEntryId ? record.ledgerEntryId.toHexString() : null,
    paymentRefundRef: record.paymentRefundRef ?? null,
    stripeRefundAttempted: record.stripeRefundAttempted,
    stripeRefundError: record.stripeRefundError ?? null,
    ...(order ? { orderSnapshot: toOrderSnapshotDto(order, alreadyRefundedMinor) } : {}),
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

async function assertActiveAdmin(adminUserId: string) {
  const parsed = ObjectIdSchema.safeParse(adminUserId);
  if (!parsed.success) {
    throw new RefundRequestDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsed.data);
  if (!actor || actor.status !== 'Active' || actor.role !== 'admin') {
    throw new RefundRequestDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }
  return actor;
}

export async function getCustomerOrderRefundContext(
  customerId: string,
  orderId: string,
  now = new Date(),
): Promise<CustomerOrderRefundContextDto> {
  if (!ObjectIdSchema.safeParse(orderId).success) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const order = await findOrderByIdForCustomerLean(orderId, customerId);
  if (!order) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const [requests, alreadyRefundedMinor] = await Promise.all([
    listRefundRequestsByOrderIdLean(order._id),
    sumRefundedAmountForOrder(order._id),
  ]);

  const hasActiveRequest = requests.some((r) => r.status === 'PENDING' || r.status === 'APPROVED');
  const eligibility = evaluateRefundRequestEligibilityPure({
    order,
    alreadyRefundedMinor,
    hasActiveRequest,
    now,
  });

  return {
    eligibility,
    requests: requests.map((r) => toRefundRequestDto(r, order, alreadyRefundedMinor)),
  };
}

export async function createCustomerRefundRequest(
  customerId: string,
  orderId: string,
  input: CreateRefundRequestInput,
  ctx: RefundRequestServiceContext,
): Promise<RefundRequestDto> {
  if (!ObjectIdSchema.safeParse(orderId).success) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const actor = await findUserByIdLean(customerId);
  if (!actor || actor.status !== 'Active') {
    throw new RefundRequestDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active customer account is required.',
    });
  }

  const now = ctx.now ?? new Date();

  // Verify signed Cloudinary uploadRefs belong strictly to this customer & refund_evidence purpose.
  const evidenceImages: Array<{ imageUrl: string; imagePublicId: string }> = [];
  if (input.uploadRefs.length > 0) {
    if (!ctx.uploadRefHmacKey) {
      throw new RefundRequestDomainError({
        httpStatus: 503,
        code: 'MEDIA_UNAVAILABLE',
        message: 'Media verification is temporarily unavailable.',
      });
    }
    for (const uploadRef of input.uploadRefs) {
      try {
        const claims = verifySignedUploadRef(uploadRef, {
          expectedActorId: actor._id.toHexString(),
          expectedPurpose: 'refund_evidence',
          hmacKey: ctx.uploadRefHmacKey,
          now,
        });
        evidenceImages.push({
          imageUrl: claims.imageUrl,
          imagePublicId: claims.imagePublicId,
        });
      } catch (error: unknown) {
        if (error instanceof MediaDomainError) {
          throw new RefundRequestDomainError({
            httpStatus: error.httpStatus,
            code: error.code,
            message: error.message,
          });
        }
        throw error;
      }
    }
  }

  try {
    const created = await withTransaction(async (session) => {
      const order = await findOrderByIdForCustomerLean(orderId, customerId, session);
      if (!order) {
        throw new RefundRequestDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      const [activeExisting, alreadyRefundedMinor] = await Promise.all([
        findActiveRefundRequestForOrderLean(order._id, session),
        sumRefundedAmountForOrder(order._id, session),
      ]);

      const eligibility = evaluateRefundRequestEligibilityPure({
        order,
        alreadyRefundedMinor,
        hasActiveRequest: Boolean(activeExisting),
        now,
      });

      if (!eligibility.eligible) {
        throw new RefundRequestDomainError({
          httpStatus: 409,
          code: eligibility.reasonCode ?? 'REFUND_REQUEST_NOT_ELIGIBLE',
          message: eligibility.reasonMessage ?? 'This order is not eligible for a refund request.',
        });
      }

      const computed = computeServerRequestedRefundAmount({
        order,
        isFullOrder: input.isFullOrder,
        requestedItems: input.items,
        remainingRefundableMinor: eligibility.remainingRefundableMinor,
      });

      const record = await createRefundRequestRecord(
        {
          orderId: order._id,
          orderNumber: order.orderNumber,
          userId: actor._id,
          customerName: actor.name,
          customerEmail: actor.email ?? null,
          paymentMethod: order.paymentMethod,
          isFullOrder: input.isFullOrder,
          items: computed.items.map((item) => ({
            productId: new Types.ObjectId(item.productId),
            title: item.title,
            quantity: item.quantity,
            priceSnapshotMinor: item.priceSnapshotMinor,
            lineTotalMinor: item.lineTotalMinor,
          })),
          reason: input.reason,
          note: input.note,
          evidenceImages,
          currency: order.currency,
          orderTotalMinor: order.pricing.totalMinor,
          requestedAmountMinor: computed.requestedAmountMinor,
        },
        session,
      );

      await appendAuditLog(
        {
          operationKey: `refund-request:create:${record._id.toHexString()}`,
          actorType: 'User',
          actorId: actor._id.toHexString(),
          action: 'REFUND_REQUEST_CREATED',
          entityType: 'RefundRequest',
          entityId: record._id.toHexString(),
          after: {
            orderId: order._id.toHexString(),
            orderNumber: order.orderNumber,
            reason: record.reason,
            requestedAmountMinor: record.requestedAmountMinor,
            evidenceCount: record.evidenceImages.length,
          },
          correlationId: ctx.correlationId,
        },
        session,
      );

      await notifyActiveAdminsWithOutbox(
        {
          baseEventId: `notify:refund-req-created:${record._id.toHexString()}`,
          type: 'payments.refund_queued',
          title: `Refund request for ${order.orderNumber}`,
          body: `${actor.name} requested a manual refund (${record.reason.replaceAll('_', ' ')}).`,
          resourceType: 'Order',
          resourceId: order._id,
        },
        session,
      ).catch(() => undefined);

      return { record, order, alreadyRefundedMinor };
    });

    return toRefundRequestDto(created.record, created.order, created.alreadyRefundedMinor);
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'REFUND_REQUEST_DUPLICATE_OPEN',
        message: 'An active refund request is already open for this order.',
      });
    }
    throw error;
  }
}

export async function listAdminRefundRequests(
  adminUserId: string,
  query: AdminRefundRequestsQuery,
): Promise<AdminRefundRequestsListDto> {
  await assertActiveAdmin(adminUserId);

  const [records, counts] = await Promise.all([
    listAdminRefundRequestsLean({
      ...(query.status ? { status: query.status } : {}),
      ...(query.orderId ? { orderId: new Types.ObjectId(query.orderId) } : {}),
      ...(query.search ? { search: query.search } : {}),
      limit: query.limit,
    }),
    countRefundRequestsByStatus(),
  ]);

  const orderMap = await findOrdersMapByIds(records.map((r) => r.orderId));
  const refundedTotals = new Map<string, number>();
  const uniqueOrderIds = Array.from(new Set(records.map((r) => r.orderId.toHexString())));
  await Promise.all(
    uniqueOrderIds.map(async (oid) => {
      refundedTotals.set(oid, await sumRefundedAmountForOrder(oid));
    }),
  );

  return {
    items: records.map((r) =>
      toRefundRequestDto(
        r,
        orderMap.get(r.orderId.toHexString()),
        refundedTotals.get(r.orderId.toHexString()) ?? 0,
      ),
    ),
    counts,
  };
}

export async function approveOrRefundManualRequest(
  adminUserId: string,
  requestId: string,
  input: ApproveRefundRequestInput,
  ctx: RefundRequestServiceContext,
  stripeAdapter?: StripeRefundAdapter | null,
): Promise<RefundRequestDto> {
  const admin = await assertActiveAdmin(adminUserId);
  if (!ObjectIdSchema.safeParse(requestId).success) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'REFUND_REQUEST_NOT_FOUND',
      message: 'Refund request not found.',
    });
  }

  const now = ctx.now ?? new Date();
  const targetStatus = input.markRefunded ? 'REFUNDED' : 'APPROVED';

  // Read request first so Stripe API call (if configured & requested) runs outside the Mongo tx.
  const preloaded = await findRefundRequestByIdLean(requestId);
  if (!preloaded) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'REFUND_REQUEST_NOT_FOUND',
      message: 'Refund request not found.',
    });
  }
  if (preloaded.version !== input.expectedVersion) {
    throw new RefundRequestDomainError({
      httpStatus: 409,
      code: 'VERSION_CONFLICT',
      message: 'This refund request was updated by another admin. Refresh and try again.',
    });
  }
  if (!canTransitionRefundRequestStatus(preloaded.status, targetStatus)) {
    throw new RefundRequestDomainError({
      httpStatus: 409,
      code: 'REFUND_REQUEST_INVALID_TRANSITION',
      message: `Cannot transition refund request from ${preloaded.status} to ${targetStatus}.`,
    });
  }

  const preOrder = await findOrderByIdLean(preloaded.orderId);
  if (!preOrder) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Associated order not found.',
    });
  }

  const preAlreadyRefunded = await sumRefundedAmountForOrder(preOrder._id);
  const preRemaining = Math.max(0, preOrder.pricing.totalMinor - preAlreadyRefunded);
  if (preRemaining <= 0) {
    throw new RefundRequestDomainError({
      httpStatus: 409,
      code: 'REFUND_REQUEST_ALREADY_REFUNDED',
      message: 'This order has already been fully refunded.',
    });
  }

  const resolvedAmountMinor =
    input.approvedAmountMinor ?? preloaded.approvedAmountMinor ?? preloaded.requestedAmountMinor;
  if (resolvedAmountMinor > preRemaining || resolvedAmountMinor > preOrder.pricing.totalMinor) {
    throw new RefundRequestDomainError({
      httpStatus: 409,
      code: 'REFUND_REQUEST_AMOUNT_EXCEEDS_PAID',
      message: `Approved refund amount cannot exceed the remaining paid balance (${preRemaining} minor units).`,
    });
  }

  let stripeRefundAttempted = preloaded.stripeRefundAttempted;
  let stripeRefundError: string | null = null;
  let resolvedRefundRef =
    input.paymentRefundRef?.trim() ||
    preloaded.paymentRefundRef ||
    (input.markRefunded
      ? preOrder.paymentMethod === 'cod'
        ? `COD-REF-${preOrder.orderNumber}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : `MANUAL-REF-${preOrder.orderNumber}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
      : null);

  if (input.markRefunded && preOrder.paymentMethod === 'stripe' && stripeAdapter) {
    const primaryAttempt = await findPrimaryPaidAttemptForOrder(preOrder._id);
    if (
      primaryAttempt &&
      (primaryAttempt.stripePaymentIntentId || primaryAttempt.stripeChargeId)
    ) {
      stripeRefundAttempted = true;
      try {
        const stripeRes = await stripeAdapter.createRefund({
          paymentIntentId: primaryAttempt.stripePaymentIntentId ?? null,
          chargeId: primaryAttempt.stripeChargeId ?? null,
          amountMinor: resolvedAmountMinor,
          currency: preOrder.currency,
          idempotencyKey: `qc-manual-refund-${preloaded._id.toHexString()}-v${preloaded.version}`,
          reason: input.adminNote ?? preloaded.reason,
        });
        resolvedRefundRef = stripeRes.refundId;
      } catch (err: unknown) {
        stripeRefundError =
          err instanceof Error
            ? err.message.slice(0, 280)
            : 'Stripe refund call failed; recorded as manual refund reference.';
      }
    }
  }

  const updated = await withTransaction(async (session) => {
    const order = await findOrderByIdLean(preloaded.orderId, session);
    if (!order) {
      throw new RefundRequestDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Associated order not found.',
      });
    }

    const alreadyRefunded = await sumRefundedAmountForOrder(order._id, session);
    const remaining = Math.max(0, order.pricing.totalMinor - alreadyRefunded);
    if (resolvedAmountMinor > remaining) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'REFUND_REQUEST_AMOUNT_EXCEEDS_PAID',
        message: `Approved refund amount exceeds remaining refundable balance (${remaining} minor units).`,
      });
    }

    let ledgerEntryId: Types.ObjectId | null = preloaded.ledgerEntryId ?? null;

    if (input.markRefunded) {
      // Link/record in M12 Payment/Refund Ledger (RefundModel) for Stripe orders when possible
      if (order.paymentMethod === 'stripe') {
        const primaryAttempt = await findPrimaryPaidAttemptForOrder(order._id, session);
        if (primaryAttempt) {
          const existingLedger = await findRefundByPaymentAttemptIdLean(primaryAttempt._id, session);
          if (existingLedger) {
            ledgerEntryId = existingLedger._id;
          } else {
            const refundDoc = new RefundModel({
              orderId: order._id,
              paymentAttemptId: primaryAttempt._id,
              customerId: order.customerId,
              provider: 'stripe',
              reasonType: order.orderStatus === 'Cancelled' ? 'Cancellation' : 'FailedDelivery',
              reason: (input.adminNote ?? `Manual refund approved: ${preloaded.reason}`).slice(0, 500),
              status: 'Refunded',
              amountMinor: resolvedAmountMinor,
              currency: order.currency,
              stripeRefundId:
                resolvedRefundRef && resolvedRefundRef.startsWith('re_')
                  ? resolvedRefundRef
                  : null,
              providerOperationVersion: 1,
              providerIdempotencyKey: `manual-refund-req-${preloaded._id.toHexString()}`,
              priorProviderOperations: [],
              failureCode: null,
              failureReason: stripeRefundError,
              refundedAt: now,
              failedAt: null,
              initiatedBy: admin._id,
              version: 0,
            });
            await refundDoc.save({ session });
            ledgerEntryId = refundDoc._id;
          }
        }
      }

      // Update Order.paymentStatus to Refunded when total refunded covers the full order total.
      if (alreadyRefunded + resolvedAmountMinor >= order.pricing.totalMinor) {
        await OrderModel.findByIdAndUpdate(
          order._id,
          {
            $set: { paymentStatus: 'Refunded' },
            $inc: { version: 1 },
          },
          { session },
        ).exec();
      }
    }

    const updatedRecord = await transitionRefundRequestWithVersion(
      {
        id: preloaded._id,
        expectedVersion: input.expectedVersion,
        expectedStatuses: targetStatus === 'APPROVED' ? ['PENDING'] : ['PENDING', 'APPROVED'],
        set: {
          status: targetStatus,
          approvedAmountMinor: resolvedAmountMinor,
          adminNote: input.adminNote ?? preloaded.adminNote ?? 'Approved by administrator.',
          reviewedBy: admin._id,
          reviewedAt: preloaded.reviewedAt ?? now,
          ...(input.markRefunded ? { refundedAt: now } : {}),
          ledgerEntryId,
          paymentRefundRef: resolvedRefundRef,
          stripeRefundAttempted,
          stripeRefundError,
        },
      },
      session,
    );

    if (!updatedRecord) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'This refund request was modified concurrently. Refresh and try again.',
      });
    }

    await appendAuditLog(
      {
        operationKey: `refund-request:${targetStatus.toLowerCase()}:${updatedRecord._id.toHexString()}:v${updatedRecord.version}`,
        actorType: 'User',
        actorId: admin._id.toHexString(),
        action:
          targetStatus === 'REFUNDED'
            ? order.paymentMethod === 'cod'
              ? 'MANUAL_COD_REFUND_RECORDED'
              : 'MANUAL_STRIPE_REFUND_RECORDED'
            : 'REFUND_REQUEST_APPROVED',
        entityType: 'RefundRequest',
        entityId: updatedRecord._id.toHexString(),
        before: { status: preloaded.status, version: preloaded.version },
        after: {
          status: updatedRecord.status,
          approvedAmountMinor: updatedRecord.approvedAmountMinor,
          paymentMethod: order.paymentMethod,
          paymentRefundRef: updatedRecord.paymentRefundRef,
          ledgerEntryId: updatedRecord.ledgerEntryId?.toHexString() ?? null,
          version: updatedRecord.version,
        },
        reason: updatedRecord.adminNote ?? undefined,
        correlationId: ctx.correlationId,
      },
      session,
    );

    await createPersistentNotificationWithOutbox(
      {
        userId: order.customerId,
        eventId: `notify:refund-req:${updatedRecord._id.toHexString()}:v${updatedRecord.version}`,
        type:
          targetStatus === 'REFUNDED' ? 'payments.refund_succeeded' : 'payments.refund_queued',
        title:
          targetStatus === 'REFUNDED'
            ? `Refund processed for ${order.orderNumber}`
            : `Refund approved for ${order.orderNumber}`,
        body: updatedRecord.adminNote ?? 'Your manual refund request has been approved.',
        resourceType: 'Order',
        resourceId: order._id,
      },
      session,
    ).catch(() => undefined);

    const freshOrder = await findOrderByIdLean(order._id, session);
    const totalRefundedAfter = alreadyRefunded + (input.markRefunded ? resolvedAmountMinor : 0);
    return { updatedRecord, freshOrder: freshOrder ?? order, totalRefundedAfter };
  });

  return toRefundRequestDto(updated.updatedRecord, updated.freshOrder, updated.totalRefundedAfter);
}

export async function rejectManualRefundRequest(
  adminUserId: string,
  requestId: string,
  input: RejectRefundRequestInput,
  ctx: RefundRequestServiceContext,
): Promise<RefundRequestDto> {
  const admin = await assertActiveAdmin(adminUserId);
  if (!ObjectIdSchema.safeParse(requestId).success) {
    throw new RefundRequestDomainError({
      httpStatus: 404,
      code: 'REFUND_REQUEST_NOT_FOUND',
      message: 'Refund request not found.',
    });
  }

  const now = ctx.now ?? new Date();

  const result = await withTransaction(async (session) => {
    const existing = await findRefundRequestByIdLean(requestId, session);
    if (!existing) {
      throw new RefundRequestDomainError({
        httpStatus: 404,
        code: 'REFUND_REQUEST_NOT_FOUND',
        message: 'Refund request not found.',
      });
    }
    if (existing.version !== input.expectedVersion) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'This refund request was updated by another admin. Refresh and try again.',
      });
    }
    if (!canTransitionRefundRequestStatus(existing.status, 'REJECTED')) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'REFUND_REQUEST_INVALID_TRANSITION',
        message: `Cannot reject a refund request in status ${existing.status}.`,
      });
    }

    const updatedRecord = await transitionRefundRequestWithVersion(
      {
        id: existing._id,
        expectedVersion: input.expectedVersion,
        expectedStatuses: ['PENDING'],
        set: {
          status: 'REJECTED',
          adminNote: input.adminNote,
          reviewedBy: admin._id,
          reviewedAt: now,
        },
      },
      session,
    );

    if (!updatedRecord) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'This refund request was modified concurrently. Refresh and try again.',
      });
    }

    const order = await findOrderByIdLean(existing.orderId, session);
    const alreadyRefunded = order ? await sumRefundedAmountForOrder(order._id, session) : 0;

    await appendAuditLog(
      {
        operationKey: `refund-request:rejected:${updatedRecord._id.toHexString()}:v${updatedRecord.version}`,
        actorType: 'User',
        actorId: admin._id.toHexString(),
        action: 'REFUND_REQUEST_REJECTED',
        entityType: 'RefundRequest',
        entityId: updatedRecord._id.toHexString(),
        before: { status: existing.status, version: existing.version },
        after: {
          status: 'REJECTED',
          adminNote: input.adminNote,
          version: updatedRecord.version,
        },
        reason: input.adminNote,
        correlationId: ctx.correlationId,
      },
      session,
    );

    if (order) {
      await createPersistentNotificationWithOutbox(
        {
          userId: order.customerId,
          eventId: `notify:refund-req-rej:${updatedRecord._id.toHexString()}:v${updatedRecord.version}`,
          type: 'payments.refund_failed',
          title: `Refund request update for ${order.orderNumber}`,
          body: `Your refund request was rejected: ${input.adminNote}`,
          resourceType: 'Order',
          resourceId: order._id,
        },
        session,
      ).catch(() => undefined);
    }

    return { updatedRecord, order, alreadyRefunded };
  });

  return toRefundRequestDto(result.updatedRecord, result.order ?? undefined, result.alreadyRefunded);
}
