import type { AggregateType } from '@quickcart/contracts';

const SHARED_SAFE_AUDIT_KEYS = new Set([
  'id',
  'orderId',
  'orderNumber',
  'paymentAttemptId',
  'refundId',
  'assignmentId',
  'reservationId',
  'categoryId',
  'productId',
  'userId',
  'actorId',
  'customerId',
  'courierId',
  'formerCourierId',
  'jobId',
  'webhookEventId',
  'outboxEventId',
  'status',
  'previousStatus',
  'nextStatus',
  'orderStatus',
  'paymentStatus',
  'fulfillmentStatus',
  'custodyStatus',
  'stockStatus',
  'role',
  'method',
  'kind',
  'decision',
  'action',
  'reasonType',
  'reason',
  'errorCode',
  'lastErrorCode',
  'failureReason',
  'errorMessage',
  'resolutionReason',
  'version',
  'expectedVersion',
  'attemptNumber',
  'attemptCount',
  'maxAttempts',
  'nextAttemptAt',
  'providerOperationVersion',
  'codeVersion',
  'previousCodeVersion',
  'nextCodeVersion',
  'regenerationCount',
  'failedAttempts',
  'totalFailedAttempts',
  'remainingAttempts',
  'isActive',
  'isAvailable',
  'isOrderingEnabled',
  'isPrimary',
  'verified',
  'emailVerified',
  'phoneVerified',
  'emailChanged',
  'phoneChanged',
  'avatarChanged',
  'hasPhone',
  'hasAvatar',
  'sessionVersion',
  'onHand',
  'reserved',
  'onHandDelta',
  'reservedDelta',
  'onHandAfter',
  'reservedAfter',
  'delta',
  'priceMinor',
  'subtotalMinor',
  'deliveryFeeMinor',
  'totalMinor',
  'amountMinor',
  'settledAmountMinor',
  'payoutMinor',
  'courierPayoutMinor',
  'minimumSubtotalMinor',
  'freeDeliveryThresholdMinor',
  'currency',
  'returnedSellableQty',
  'damagedQty',
  'missingQty',
  'replacementNeededQty',
  'itemCount',
  'occurredAt',
  'createdAt',
  'updatedAt',
  'dispatchedAt',
  'claimedAt',
  'revokedAt',
  'pickedUpAt',
  'startedAt',
  'failedAt',
  'completedAt',
  'deliveredAt',
  'cancelledAt',
  'expiresAt',
  'regeneratedAt',
  'resolvedAt',
  'resolvedBy',
  'refundedAt',
  'paidAt',
  'lastHeartbeatAt',
  'cooldownSeconds',
  'deliveryRadiusMeters',
  'reservationMinutes',
  'offerMinutes',
  'staleLocationSeconds',
  'enabledPaymentMethods',
  'businessHours',
  'timeZone',
  'taxPolicyVersion',
  'closedReason',
  'name',
  'slug',
  'sku',
  'title',
  'unit',
  'sortOrder',
  'lowStockThreshold',
  'coarseArea',
  'locationMode',
  'reconcileOutcome',
  'outcome',
  'purgedCounts',
  'policyVersion',
  'items',
]);

const ENTITY_EXTRA_ALLOWLIST: Partial<Record<AggregateType, ReadonlySet<string>>> = {
  StoreSettings: new Set(['storeKey', 'hasLocation', 'hasContactEmail', 'hasContactPhone']),
  User: new Set(['hasPassword', 'googleLinked', 'activeOrderId', 'activeAssignmentId']),
  GroceryItem: new Set(['isLowStock', 'availableStock']),
  Order: new Set(['hasRefund', 'refundStatus', 'reservationStatus']),
  PaymentAttempt: new Set(['stripeSessionId', 'stripePaymentIntentId', 'stripeChargeId', 'source']),
  Refund: new Set(['stripeRefundId', 'priorOperationsCount']),
  DeliveryAssignment: new Set(['trackingStopped', 'otpConsumed']),
  DeliveryOtp: new Set(['maxTotalFailedAttempts', 'maxRegenerations']),
  OperationJob: new Set(['jobType', 'aggregateType', 'aggregateId']),
  EventOutbox: new Set(['eventType', 'aggregateType', 'aggregateId']),
  WebhookEvent: new Set(['provider', 'eventType', 'objectId']),
  InventoryReservation: new Set(['itemsCount']),
};

const INTERNAL_REPLAY_KEYS = new Set(['requestHash', 'result']);

const FORBIDDEN_AUDIT_KEYS_LOWER = new Set([
  'otp',
  'otpcode',
  'plaintextotp',
  'password',
  'passwordhash',
  'token',
  'rawtoken',
  'tokendigest',
  'resettoken',
  'verificationtoken',
  'secret',
  'clientsecret',
  'webhooksecret',
  'signingkey',
  'hmackey',
  'encryptionkey',
  'ciphertext',
  'nonce',
  'authtag',
  'verifier',
  'cardnumber',
  'cvv',
  'cvc',
  'pan',
  'rawpayload',
  'rawwebhookpayload',
  'authorization',
  'cookie',
  'leasetoken',
  'signature',
  'apikey',
  'mongodb_uri',
  'mongouri',
  'checkouturl',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'coordinates',
  'latestlocation',
  'address',
  'deliveryaddress',
  'street',
  'line1',
  'line2',
  'landmark',
  'postalcode',
  'pincode',
  'phone',
  'contactphone',
  'mobile',
  'email',
  'normalizedemail',
  'customeremail',
  'messagetext',
  'body',
  'message',
  'operationkey',
  'provideridempotencykey',
]);

function scrubUnsafeString(value: string): string {
  return value
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_URI]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (value instanceof Date) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeNestedValue(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
  depth: number,
  options: { stripInternalReplayFields: boolean },
): unknown {
  if (depth > 4) {
    return '[TRUNCATED]';
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = scrubUnsafeString(value);
    return trimmed.length > 500 ? `${trimmed.slice(0, 497)}...` : trimmed;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((entry) => sanitizeNestedValue(entry, allowedKeys, depth + 1, options))
      .filter((entry) => entry !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value)) {
      if (
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype' ||
        key.startsWith('$')
      ) {
        continue;
      }
      const lower = key.toLowerCase();
      if (FORBIDDEN_AUDIT_KEYS_LOWER.has(lower)) {
        continue;
      }
      if (options.stripInternalReplayFields && INTERNAL_REPLAY_KEYS.has(key)) {
        continue;
      }
      if (!allowedKeys.has(key)) {
        continue;
      }
      const sanitized = sanitizeNestedValue(rawVal, allowedKeys, depth + 1, options);
      if (sanitized !== undefined) {
        out[key] = sanitized;
      }
    }
    return out;
  }
  if (typeof value === 'object' && value !== null && 'toHexString' in value) {
    const maybeHex = (value as { toHexString?: () => string }).toHexString;
    if (typeof maybeHex === 'function') {
      return maybeHex.call(value);
    }
  }
  return undefined;
}

export function getAllowedAuditKeysForEntity(entityType: AggregateType): ReadonlySet<string> {
  const extra = ENTITY_EXTRA_ALLOWLIST[entityType];
  if (!extra) {
    return SHARED_SAFE_AUDIT_KEYS;
  }
  return new Set([...SHARED_SAFE_AUDIT_KEYS, ...extra]);
}

/**
 * Centralized allowlist-first redaction helper for AuditLog `before` / `after`
 * snapshots. Drops secrets, tokens, OTPs, raw payloads, exact coordinates,
 * full street addresses, phones, emails, chat bodies, and (on HTTP reads)
 * internal idempotency replay containers (`requestHash`, `result`).
 */
export function redactAuditSnapshot(
  entityType: AggregateType,
  snapshot: Record<string, unknown> | undefined | null,
  options: { stripInternalReplayFields?: boolean } = {},
): Record<string, unknown> | undefined {
  if (!snapshot || !isPlainObject(snapshot)) {
    return undefined;
  }
  const stripInternal = options.stripInternalReplayFields ?? true;
  const allowedKeys = getAllowedAuditKeysForEntity(entityType);
  const sanitized = sanitizeNestedValue(snapshot, allowedKeys, 0, {
    stripInternalReplayFields: stripInternal,
  });
  if (!isPlainObject(sanitized) || Object.keys(sanitized).length === 0) {
    return undefined;
  }
  return sanitized;
}

/**
 * Helper for creating safe allowlisted `before` / `after` write snapshots
 * inside domain mutations without duplicating redaction rules.
 */
export function createRedactedAuditSnapshot(
  entityType: AggregateType,
  snapshot: Record<string, unknown> | undefined | null,
): Record<string, unknown> | undefined {
  return redactAuditSnapshot(entityType, snapshot, { stripInternalReplayFields: true });
}
