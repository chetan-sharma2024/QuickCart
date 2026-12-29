import {
  ReconciliationReportDtoSchema,
  type ReconciliationFindingDto,
  type ReconciliationReportDto,
} from '@quickcart/contracts';
import {
  DeliveryAssignmentModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryReservationModel,
  OperationJobModel,
  OrderModel,
  PaymentAttemptModel,
  RefundModel,
  WebhookEventModel,
} from '@quickcart/persistence';

export interface ReconciliationCheckOptions {
  now?: Date;
  sampleLimit?: number;
}

/**
 * Pure read-only invariant checker for unit tests and live reconciliation sweeps.
 * Never auto-edits money, stock, or order statuses; strictly emits diagnostic findings.
 */
export function detectInventoryInvariantAnomalies(input: {
  items: ReadonlyArray<{
    id: string;
    name: string;
    onHand: number;
    reserved: number;
  }>;
  activeReservedByProduct: ReadonlyMap<string, number>;
  detectedAtIso: string;
}): ReconciliationFindingDto[] {
  const findings: ReconciliationFindingDto[] = [];

  for (const item of input.items) {
    if (item.onHand < 0 || item.reserved < 0 || item.reserved > item.onHand) {
      findings.push({
        kind: 'inventory_counter_mismatch',
        severity: 'critical',
        collection: 'groceryitems',
        entityId: item.id,
        summary: `Product "${item.name}" violates stock bounds (onHand=${item.onHand}, reserved=${item.reserved}).`,
        detectedAt: input.detectedAtIso,
      });
      continue;
    }

    const expectedReserved = input.activeReservedByProduct.get(item.id) ?? 0;
    if (item.reserved !== expectedReserved) {
      findings.push({
        kind: 'inventory_counter_mismatch',
        severity: 'warning',
        collection: 'groceryitems',
        entityId: item.id,
        summary: `Product "${item.name}" reserved counter (${item.reserved}) differs from active reservations sum (${expectedReserved}).`,
        detectedAt: input.detectedAtIso,
      });
    }
  }

  return findings;
}

/**
 * Runs read-only operational reconciliation queries across existing collections
 * to surface anomalies without destructive mutations or auto-repairs.
 */
export async function runOperationalReconciliationChecks(
  options: ReconciliationCheckOptions = {},
): Promise<ReconciliationReportDto> {
  const now = options.now ?? new Date();
  const detectedAtIso = now.toISOString();
  const limit = Math.max(1, Math.min(options.sampleLimit ?? 50, 200));
  const findings: ReconciliationFindingDto[] = [];

  const [
    allProducts,
    activeReservations,
    overdueReservations,
    paidAttempts,
    failedOrMismatchRefunds,
    stuckJobs,
    stuckOutboxes,
    stuckWebhooks,
    deadOutboxes,
    heldFailedAssignments,
    deliveryFailedOrders,
  ] = await Promise.all([
    GroceryItemModel.find({}, { _id: 1, name: 1, onHand: 1, reserved: 1 }).lean().exec(),
    InventoryReservationModel.find(
      { status: 'Active' },
      { _id: 1, orderId: 1, items: 1, expiresAt: 1 },
    )
      .lean()
      .exec(),
    InventoryReservationModel.find(
      { status: 'Active', expiresAt: { $lte: now } },
      { _id: 1, orderId: 1, expiresAt: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
    PaymentAttemptModel.find(
      { status: 'Paid' },
      { _id: 1, orderId: 1, settledAmountMinor: 1, amountMinor: 1 },
    )
      .sort({ createdAt: -1 })
      .limit(limit * 2)
      .lean()
      .exec(),
    RefundModel.find(
      { status: { $in: ['RefundFailed', 'Refunded'] } },
      { _id: 1, orderId: 1, paymentAttemptId: 1, status: 1, failureReason: 1 },
    )
      .sort({ createdAt: -1 })
      .limit(limit * 2)
      .lean()
      .exec(),
    OperationJobModel.find(
      { status: 'Processing', leaseUntil: { $lte: now } },
      { _id: 1, jobType: 1, leaseUntil: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
    EventOutboxModel.find(
      { status: 'Processing', leaseUntil: { $lte: now } },
      { _id: 1, eventType: 1, leaseUntil: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
    WebhookEventModel.find(
      { status: 'Processing', leaseUntil: { $lte: now } },
      { _id: 1, eventType: 1, leaseUntil: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
    EventOutboxModel.find({ status: 'DeadLetter' }, { _id: 1, eventType: 1, lastErrorCode: 1 })
      .limit(limit)
      .lean()
      .exec(),
    DeliveryAssignmentModel.find(
      { status: 'Failed', custodyStatus: 'Held' },
      { _id: 1, orderId: 1, failedAt: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
    OrderModel.find(
      { orderStatus: 'DeliveryFailed' },
      { _id: 1, orderNumber: 1, currentAssignmentId: 1, paymentAttemptId: 1, reservationId: 1 },
    )
      .limit(limit)
      .lean()
      .exec(),
  ]);

  // 1. Inventory counter & active reservation invariants
  const reservedSumByProduct = new Map<string, number>();
  for (const res of activeReservations) {
    for (const line of res.items ?? []) {
      const pid = line.productId.toHexString();
      reservedSumByProduct.set(pid, (reservedSumByProduct.get(pid) ?? 0) + line.quantity);
    }
  }
  findings.push(
    ...detectInventoryInvariantAnomalies({
      items: allProducts.map((p) => ({
        id: p._id.toHexString(),
        name: p.name,
        onHand: p.onHand,
        reserved: p.reserved,
      })),
      activeReservedByProduct: reservedSumByProduct,
      detectedAtIso,
    }),
  );

  // 2. Overdue active reservations
  for (const res of overdueReservations) {
    findings.push({
      kind: 'reservation_overdue',
      severity: 'warning',
      collection: 'inventoryreservations',
      entityId: res._id.toHexString(),
      summary: `Active reservation for order ${res.orderId.toHexString()} expired at ${res.expiresAt.toISOString()} and awaits expiry sweep.`,
      detectedAt: detectedAtIso,
    });
  }

  // 3. Unmatched Paid PaymentAttempts vs Orders & Refunds
  const relatedOrderIds = Array.from(
    new Set([
      ...paidAttempts.map((a) => a.orderId.toHexString()),
      ...failedOrMismatchRefunds.map((r) => r.orderId.toHexString()),
    ]),
  );
  const relatedOrders =
    relatedOrderIds.length > 0
      ? await OrderModel.find(
          { _id: { $in: relatedOrderIds } },
          { _id: 1, orderNumber: 1, orderStatus: 1, paymentStatus: 1, primaryPaymentAttemptId: 1 },
        )
          .lean()
          .exec()
      : [];
  const ordersById = new Map(relatedOrders.map((o) => [o._id.toHexString(), o]));

  const attemptRefunds =
    paidAttempts.length > 0
      ? await RefundModel.find(
          { paymentAttemptId: { $in: paidAttempts.map((p) => p._id) } },
          { _id: 1, paymentAttemptId: 1, status: 1 },
        )
          .lean()
          .exec()
      : [];
  const refundsByAttemptId = new Map(
    attemptRefunds.map((r) => [r.paymentAttemptId.toHexString(), r]),
  );

  for (const attempt of paidAttempts) {
    const order = ordersById.get(attempt.orderId.toHexString());
    if (!order) {
      findings.push({
        kind: 'orphaned_order_reference',
        severity: 'critical',
        collection: 'paymentattempts',
        entityId: attempt._id.toHexString(),
        summary: `Paid PaymentAttempt references missing order ${attempt.orderId.toHexString()}.`,
        detectedAt: detectedAtIso,
      });
      continue;
    }

    const linkedRefund = refundsByAttemptId.get(attempt._id.toHexString());
    const isPrimary = order.primaryPaymentAttemptId?.equals(attempt._id) ?? false;
    if (isPrimary && (order.paymentStatus === 'Pending' || order.paymentStatus === 'Failed')) {
      findings.push({
        kind: 'unmatched_paid_payment_attempt',
        severity: 'critical',
        collection: 'paymentattempts',
        entityId: attempt._id.toHexString(),
        summary: `Order ${order.orderNumber} primary payment attempt is Paid while order.paymentStatus is ${order.paymentStatus}.`,
        detectedAt: detectedAtIso,
      });
    } else if (!isPrimary && !linkedRefund) {
      findings.push({
        kind: 'unmatched_paid_payment_attempt',
        severity: 'critical',
        collection: 'paymentattempts',
        entityId: attempt._id.toHexString(),
        summary: `Secondary Paid PaymentAttempt on order ${order.orderNumber} lacks a compensating Refund obligation.`,
        detectedAt: detectedAtIso,
      });
    } else if (order.orderStatus === 'Cancelled' && !linkedRefund) {
      findings.push({
        kind: 'unmatched_paid_payment_attempt',
        severity: 'critical',
        collection: 'paymentattempts',
        entityId: attempt._id.toHexString(),
        summary: `Paid PaymentAttempt on cancelled order ${order.orderNumber} lacks a Refund obligation.`,
        detectedAt: detectedAtIso,
      });
    }
  }

  // 4. Refund mismatches & failed refunds
  for (const refund of failedOrMismatchRefunds) {
    const order = ordersById.get(refund.orderId.toHexString());
    if (!order) {
      findings.push({
        kind: 'orphaned_order_reference',
        severity: 'critical',
        collection: 'refunds',
        entityId: refund._id.toHexString(),
        summary: `Refund references missing order ${refund.orderId.toHexString()}.`,
        detectedAt: detectedAtIso,
      });
      continue;
    }

    if (refund.status === 'RefundFailed') {
      findings.push({
        kind: 'refund_order_mismatch',
        severity: 'critical',
        collection: 'refunds',
        entityId: refund._id.toHexString(),
        summary: `Refund for order ${order.orderNumber} is RefundFailed (${refund.failureReason ?? 'no provider detail'}).`,
        detectedAt: detectedAtIso,
      });
    } else if (
      refund.status === 'Refunded' &&
      order.primaryPaymentAttemptId &&
      order.paymentStatus === 'Paid'
    ) {
      const attempt = await PaymentAttemptModel.findById(refund.paymentAttemptId, {
        _id: 1,
        isPrimary: 1,
      })
        .lean()
        .exec();
      if (attempt?.isPrimary) {
        findings.push({
          kind: 'refund_order_mismatch',
          severity: 'warning',
          collection: 'refunds',
          entityId: refund._id.toHexString(),
          summary: `Primary Refund is Refunded while order ${order.orderNumber} paymentStatus remains Paid.`,
          detectedAt: detectedAtIso,
        });
      }
    }
  }

  // 5. Stuck Processing leases
  for (const job of stuckJobs) {
    findings.push({
      kind: 'stuck_processing_lease',
      severity: 'warning',
      collection: 'operationjobs',
      entityId: job._id.toHexString(),
      summary: `OperationJob (${job.jobType}) lease expired at ${job.leaseUntil?.toISOString() ?? 'unknown'}.`,
      detectedAt: detectedAtIso,
    });
  }
  for (const event of stuckOutboxes) {
    findings.push({
      kind: 'stuck_processing_lease',
      severity: 'warning',
      collection: 'eventoutboxes',
      entityId: event._id.toHexString(),
      summary: `EventOutbox (${event.eventType}) lease expired at ${event.leaseUntil?.toISOString() ?? 'unknown'}.`,
      detectedAt: detectedAtIso,
    });
  }
  for (const webhook of stuckWebhooks) {
    findings.push({
      kind: 'stuck_processing_lease',
      severity: 'warning',
      collection: 'webhookevents',
      entityId: webhook._id.toHexString(),
      summary: `WebhookEvent (${webhook.eventType}) lease expired at ${webhook.leaseUntil?.toISOString() ?? 'unknown'}.`,
      detectedAt: detectedAtIso,
    });
  }

  // 6. Dead-lettered EventOutbox
  for (const outbox of deadOutboxes) {
    findings.push({
      kind: 'failed_outbox_event',
      severity: 'warning',
      collection: 'eventoutboxes',
      entityId: outbox._id.toHexString(),
      summary: `EventOutbox (${outbox.eventType}) entered DeadLetter (${outbox.lastErrorCode ?? 'UNKNOWN'}).`,
      detectedAt: detectedAtIso,
    });
  }

  // 7. Unresolved Failed Delivery custody
  for (const assignment of heldFailedAssignments) {
    findings.push({
      kind: 'unresolved_failed_custody',
      severity: 'warning',
      collection: 'deliveryassignments',
      entityId: assignment._id.toHexString(),
      summary: `Failed DeliveryAssignment for order ${assignment.orderId.toHexString()} still holds courier custody.`,
      detectedAt: detectedAtIso,
    });
  }
  for (const order of deliveryFailedOrders) {
    if (!order.currentAssignmentId) {
      findings.push({
        kind: 'orphaned_order_reference',
        severity: 'warning',
        collection: 'orders',
        entityId: order._id.toHexString(),
        summary: `Order ${order.orderNumber} is DeliveryFailed without an active/failed currentAssignmentId.`,
        detectedAt: detectedAtIso,
      });
    }
  }

  return ReconciliationReportDtoSchema.parse({
    checkedAt: detectedAtIso,
    totalFindings: findings.length,
    findings,
  });
}
