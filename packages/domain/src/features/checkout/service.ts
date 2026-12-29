import { Types } from 'mongoose';
import {
  CheckoutInputSchema,
  CheckoutQuoteSchema,
  CreateOrderResultDtoSchema,
  DEFAULT_QUOTE_TTL_SECONDS,
  IdempotencyKeySchema,
  ObjectIdSchema,
  OrderSubmitInputSchema,
  OrdersListQuerySchema,
  computeOrderPayloadHash,
  type CheckoutInput,
  type CheckoutQuoteDto,
  type CorrelationId,
  type CreateOrderResultDto,
  type OrderDetailDto,
  type OrderSubmitInput,
  type OrderSummaryDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import type { StripePaymentTransport } from '@quickcart/integrations';
import {
  appendAuditLog,
  appendInventoryMovement,
  appendOrderStatusHistory,
  cancelPendingOrderOnExpiryAtomic,
  createInventoryReservationDocument,
  createOrderDocument,
  createPaymentAttemptDocument,
  enqueueEventOutbox,
  enqueueOperationJob,
  expirePendingPaymentAttemptAtomic,
  findActiveGlobalCampaignLean,
  findCategoriesByIdsMap,
  findCouponByCodeLean,
  findGroceryItemsByIdsMap,
  findInventoryReservationByOrderId,
  findLatestPaymentAttemptForOrder,
  findOrderByCustomerAndIdempotencyKey,
  findOrderByIdForCustomerLean,
  findOrderByIdLean,
  findPaymentAttemptByIdLean,
  findUserByIdLean,
  getStoreSettingsLean,
  listCustomerOrders,
  listDueActiveReservations,
  listOrderStatusHistoryForOrder,
  redeemCouponAtomic,
  releaseActiveReservationAtomic,
  releaseGroceryItemReservedAtomic,
  reserveGroceryItemStockAtomic,
  withTransaction,
  type OrderRecord,
  type PersistenceSession,
  type UserRecord,
} from '@quickcart/persistence';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import { convertCalendarDateRangeToUtcBounds } from '../catalog/rules.js';
import { createPersistentNotificationWithOutbox } from '../notifications/service.js';
import { createStripeCheckoutSessionForAttempt } from '../payments/service.js';
import { computeOrderFilterDigest, decodeOrderCursor, encodeOrderCursor } from './cursor.js';
import { toOrderDetailDto, toOrderPaymentSummaryDto, toOrderSummaryDto } from './dto.js';
import { CheckoutDomainError } from './errors.js';
import {
  RESERVATION_EXPIRY_REASON,
  evaluateCheckoutQuotePure,
  generateHumanOrderNumber,
} from './rules.js';

export { RESERVATION_EXPIRY_REASON };

export interface CheckoutQuoteContext {
  checkoutQuoteHmacKey: string;
  quoteTtlSeconds?: number;
  stripeProviderReady?: boolean;
  now?: Date;
}

export interface CreateCheckoutOrderContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  checkoutQuoteHmacKey: string;
  quoteTtlSeconds?: number;
  stripeProviderReady?: boolean;
  appOrigin?: string;
  stripeGateway?: StripePaymentTransport;
  now?: Date;
}

export type CreateCodOrderContext = CreateCheckoutOrderContext;

export interface CreateCodOrderHooks {
  beforeTransactionCommit?: () => Promise<void>;
  overrideOrderNumberOnce?: string;
}

async function loadActiveCustomerActor(
  customerId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  if (!ObjectIdSchema.safeParse(customerId).success) {
    throw new CheckoutDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sign in with a customer account to continue.',
    });
  }

  const user = await findUserByIdLean(customerId, session);
  if (!user) {
    throw new CheckoutDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sign in with a customer account to continue.',
    });
  }

  if (user.role !== 'customer') {
    throw new CheckoutDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Only customer accounts can place or manage checkout orders.',
    });
  }

  if (user.status === 'Suspended') {
    throw new CheckoutDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is suspended and cannot place orders.',
    });
  }

  if (user.status !== 'Active') {
    throw new CheckoutDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Activate your customer account before using checkout.',
    });
  }

  return user;
}

function assertCustomerVerifiedForCheckout(user: UserRecord, contactPhone: string): void {
  if (!user.emailVerifiedAt) {
    throw new CheckoutDomainError({
      httpStatus: 403,
      code: 'EMAIL_VERIFICATION_REQUIRED',
      message: 'Verify your email address before requesting a checkout quote or placing an order.',
      details: [
        {
          field: 'email',
          code: 'EMAIL_VERIFICATION_REQUIRED',
          message: 'Email verification is required at checkout.',
        },
      ],
    });
  }

  if (!user.phoneVerifiedAt || !user.phone) {
    throw new CheckoutDomainError({
      httpStatus: 403,
      code: 'PHONE_VERIFICATION_REQUIRED',
      message: 'Verify a contact phone number on your account before checkout.',
      details: [
        {
          field: 'contactPhone',
          code: 'PHONE_VERIFICATION_REQUIRED',
          message: 'A verified E.164 phone number is required before checkout.',
        },
      ],
    });
  }

  if (user.phone !== contactPhone.trim()) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'PHONE_MISMATCH',
      message: 'Checkout contactPhone must match your account verified phone number.',
      details: [
        {
          field: 'contactPhone',
          code: 'PHONE_MISMATCH',
          message: 'Use your verified account phone number or verify the new phone first.',
        },
      ],
    });
  }
}

async function hydrateOrderBundleResult(
  order: OrderRecord,
  session?: PersistenceSession,
): Promise<CreateOrderResultDto> {
  const [reservation, paymentAttempt, timeline] = await Promise.all([
    findInventoryReservationByOrderId(order._id, session),
    order.primaryPaymentAttemptId
      ? findPaymentAttemptByIdLean(order.primaryPaymentAttemptId, session)
      : findLatestPaymentAttemptForOrder(order._id, session),
    listOrderStatusHistoryForOrder(order._id, session),
  ]);

  if (!reservation || !paymentAttempt || timeline.length === 0) {
    throw new CheckoutDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Order aggregate state is incomplete and cannot be projected.',
    });
  }

  const orderDto = toOrderDetailDto(order, reservation, paymentAttempt, timeline);
  const paymentDto = toOrderPaymentSummaryDto(paymentAttempt, order);
  return CreateOrderResultDtoSchema.parse({
    order: orderDto,
    payment: paymentDto,
  });
}

/**
 * API-033 POST /api/checkout/quote
 * Strictly read-only authoritative quote calculation; zero DB writes.
 */
export async function quoteCheckout(
  customerId: string,
  rawInput: CheckoutInput,
  ctx: CheckoutQuoteContext,
): Promise<CheckoutQuoteDto> {
  const input = CheckoutInputSchema.parse(rawInput);
  const now = ctx.now ?? new Date();
  const quoteTtlSeconds = ctx.quoteTtlSeconds ?? DEFAULT_QUOTE_TTL_SECONDS;

  const user = await loadActiveCustomerActor(customerId);
  assertCustomerVerifiedForCheckout(user, input.contactPhone);

  const settings = await getStoreSettingsLean();
  if (!settings) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'STORE_UNCONFIGURED',
      message: 'Store settings have not been configured yet.',
    });
  }

  const productIds = input.items.map((item) => new Types.ObjectId(item.productId));
  const [productsById, globalCampaign, coupon] = await Promise.all([
    findGroceryItemsByIdsMap(productIds),
    findActiveGlobalCampaignLean(now),
    input.couponCode ? findCouponByCodeLean(input.couponCode) : Promise.resolve(null),
  ]);
  const categoryIds = Array.from(productsById.values()).map((product) => product.categoryId);
  const categoriesById = await findCategoriesByIdsMap(categoryIds);

  const evaluated = evaluateCheckoutQuotePure({
    customerId: user._id.toHexString(),
    settings,
    checkoutInput: input,
    productsById,
    categoriesById,
    globalCampaign,
    coupon,
    hmacKey: ctx.checkoutQuoteHmacKey,
    now,
    quoteTtlSeconds,
    ...(ctx.stripeProviderReady !== undefined
      ? { stripeProviderReady: ctx.stripeProviderReady }
      : {}),
  });

  return CheckoutQuoteSchema.parse(evaluated.quote);
}

/**
 * API-034 POST /api/orders
 * Atomic, idempotent COD or Stripe checkout order creation with sorted stock reservations.
 */
export async function createCheckoutOrder(
  customerId: string,
  rawInput: OrderSubmitInput,
  ctx: CreateCheckoutOrderContext,
  hooks?: CreateCodOrderHooks,
): Promise<{ result: CreateOrderResultDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw new CheckoutDomainError({
      httpStatus: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message:
        'A valid Idempotency-Key header (16–128 visible ASCII characters) is required to place an order.',
    });
  }
  const idempotencyKey = keyCheck.data;

  const input = OrderSubmitInputSchema.parse(rawInput);
  const payloadHash = await computeOrderPayloadHash(input);
  const now = ctx.now ?? new Date();
  const quoteTtlSeconds = ctx.quoteTtlSeconds ?? DEFAULT_QUOTE_TTL_SECONDS;
  const customerObjId = ObjectIdSchema.safeParse(customerId).success
    ? new Types.ObjectId(customerId)
    : null;

  if (!customerObjId) {
    throw new CheckoutDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Sign in with a customer account to place an order.',
    });
  }

  let output: { result: CreateOrderResultDto; replayed: boolean } | undefined;

  try {
    await withTransaction(async (session) => {
      const user = await loadActiveCustomerActor(customerId, session);

      // Replay check ALWAYS precedes expiry / store / quote-freshness / stock checks
      const existingOrder = await findOrderByCustomerAndIdempotencyKey(
        user._id,
        idempotencyKey,
        session,
      );
      if (existingOrder) {
        if (existingOrder.payloadHash !== payloadHash) {
          throw new CheckoutDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message:
              'This Idempotency-Key was already used for a different order payload. Generate a new key after editing your order.',
            details: [
              {
                field: 'idempotencyKey',
                code: 'IDEMPOTENCY_CONFLICT',
                message: 'Idempotency-Key cannot be reused with modified items, address, or quote.',
              },
            ],
          });
        }

        const bundle = await hydrateOrderBundleResult(existingOrder, session);
        output = { result: bundle, replayed: true };
        return;
      }

      assertCustomerVerifiedForCheckout(user, input.contactPhone);

      const validUntilMs = Date.parse(input.validUntil);
      if (!Number.isFinite(validUntilMs) || now.getTime() > validUntilMs) {
        throw new CheckoutDomainError({
          httpStatus: 409,
          code: 'QUOTE_EXPIRED',
          message: 'Your checkout quote has expired. Refresh your quote to review current totals.',
          details: [
            {
              field: 'validUntil',
              code: 'QUOTE_EXPIRED',
              message: 'Quote validity window elapsed before order submission.',
            },
          ],
        });
      }

      const settings = await getStoreSettingsLean(session);
      if (!settings) {
        throw new CheckoutDomainError({
          httpStatus: 409,
          code: 'STORE_UNCONFIGURED',
          message: 'Store settings have not been configured yet.',
        });
      }

      const productIds = input.items.map((item) => new Types.ObjectId(item.productId));
      const [productsById, globalCampaign, coupon] = await Promise.all([
        findGroceryItemsByIdsMap(productIds, session),
        findActiveGlobalCampaignLean(now, session),
        input.couponCode ? findCouponByCodeLean(input.couponCode, session) : Promise.resolve(null),
      ]);
      const categoryIds = Array.from(productsById.values()).map((p) => p.categoryId);
      const categoriesById = await findCategoriesByIdsMap(categoryIds, session);

      const evaluated = evaluateCheckoutQuotePure({
        customerId: user._id.toHexString(),
        settings,
        checkoutInput: {
          items: input.items,
          deliveryAddress: input.deliveryAddress,
          deliveryLocation: input.deliveryLocation,
          contactPhone: input.contactPhone,
          paymentMethod: input.paymentMethod,
          ...(input.couponCode ? { couponCode: input.couponCode } : {}),
        },
        productsById,
        categoriesById,
        globalCampaign,
        coupon,
        hmacKey: ctx.checkoutQuoteHmacKey,
        now,
        quoteTtlSeconds,
        validUntilOverride: input.validUntil,
        ...(ctx.stripeProviderReady !== undefined
          ? { stripeProviderReady: ctx.stripeProviderReady }
          : {}),
      });

      if (
        input.settingsVersion !== evaluated.quote.settingsVersion ||
        input.quoteFingerprint !== evaluated.quote.quoteFingerprint
      ) {
        throw new CheckoutDomainError({
          httpStatus: 409,
          code: 'QUOTE_CHANGED',
          message:
            'Prices, store settings, offers, or item details changed since your quote was created. Review an updated quote before placing your order.',
          details: [
            {
              field: 'quoteFingerprint',
              code: 'QUOTE_CHANGED',
              message: 'Accepted quote no longer matches current server values.',
            },
          ],
        });
      }

      // Atomically redeem coupon inside the transaction before creating the order
      if (evaluated.quote.pricing.couponId) {
        const redeemed = await redeemCouponAtomic({
          couponId: new Types.ObjectId(evaluated.quote.pricing.couponId),
          userId: user._id,
          now,
          session,
        });
        if (!redeemed.redeemed) {
          throw new CheckoutDomainError({
            httpStatus: 409,
            code: 'COUPON_EXHAUSTED',
            message: `Coupon "${evaluated.quote.pricing.couponCode ?? ''}" is no longer available or has reached its usage limit.`,
            details: [
              {
                field: 'couponCode',
                code: 'COUPON_EXHAUSTED',
                message: 'Remove the coupon and refresh your quote to continue.',
              },
            ],
          });
        }
      }

      const orderId = new Types.ObjectId();
      const reservationId = new Types.ObjectId();
      const paymentAttemptId = new Types.ObjectId();
      const reservationExpiresAt = new Date(now.getTime() + settings.reservationMinutes * 60_000);

      // Process items strictly sorted ascending by productId to avoid cross-order deadlocks
      const sortedInternalItems = [...evaluated.internalItems].sort((a, b) =>
        a.quoteLine.productId.localeCompare(b.quoteLine.productId),
      );

      const orderItemsSnapshot = [];
      const reservationItems = [];

      for (const entry of sortedInternalItems) {
        const line = entry.quoteLine;
        const productObjId = new Types.ObjectId(line.productId);
        const reserveOutcome = await reserveGroceryItemStockAtomic({
          productId: productObjId,
          quantity: line.quantity,
          actorId: user._id,
          session,
        });

        if (!reserveOutcome.reserved) {
          if (reserveOutcome.reason === 'INSUFFICIENT_STOCK') {
            throw new CheckoutDomainError({
              httpStatus: 409,
              code: 'STOCK_CONFLICT',
              message:
                reserveOutcome.available === 0
                  ? `"${line.name}" just sold out while placing your order.`
                  : `"${line.name}" only has ${reserveOutcome.available} unit${reserveOutcome.available === 1 ? '' : 's'} remaining.`,
              details: [
                {
                  field: 'items',
                  code: 'STOCK_CONFLICT',
                  productId: line.productId,
                  message: `Available stock is ${reserveOutcome.available}, requested ${line.quantity}.`,
                },
              ],
            });
          }

          throw new CheckoutDomainError({
            httpStatus: 409,
            code: 'ITEM_UNAVAILABLE',
            message: `"${line.name}" is no longer available for sale.`,
            details: [
              {
                field: 'items',
                code: 'ITEM_UNAVAILABLE',
                productId: line.productId,
                message: 'Product is inactive or non-sellable.',
              },
            ],
          });
        }

        const isStripeMethod = evaluated.quote.paymentMethod === 'stripe';
        await appendInventoryMovement(
          {
            productId: productObjId,
            orderId,
            reservationId,
            type: 'Reserve',
            onHandDelta: 0,
            reservedDelta: line.quantity,
            onHandAfter: reserveOutcome.item.onHand,
            reservedAfter: reserveOutcome.item.reserved,
            operationKey: `reserve:${orderId.toHexString()}:${line.productId}`,
            actorType: 'User',
            actorId: user._id,
            reason: isStripeMethod
              ? 'Reserved stock awaiting Stripe payment confirmation'
              : 'Reserved stock for Cash on Delivery order placement',
            occurredAt: now,
          },
          session,
        );

        orderItemsSnapshot.push({
          productId: productObjId,
          sku: line.sku,
          name: line.name,
          unit: line.unit,
          unitPriceMinor: line.unitPriceMinor,
          originalUnitPriceMinor: line.originalUnitPriceMinor ?? null,
          productDiscountMinor: line.productDiscountMinor ?? 0,
          discountBadge: line.discountBadge ?? null,
          quantity: line.quantity,
          lineTotalMinor: line.lineTotalMinor,
          imageUrl: line.imageUrl,
          imagePublicId: entry.imagePublicId,
        });

        reservationItems.push({
          productId: productObjId,
          quantity: line.quantity,
        });
      }

      const isStripeMethod = evaluated.quote.paymentMethod === 'stripe';
      const providerIdempotencyKey = isStripeMethod
        ? `stripe-session:${orderId.toHexString()}:a1:${paymentAttemptId.toHexString()}`
        : null;

      // Generate unique orderNumber with bounded retry on ultra-rare collision
      let createdOrder: OrderRecord | null = null;
      const maxOrderNumberAttempts = 5;
      for (let attempt = 0; attempt < maxOrderNumberAttempts; attempt++) {
        const candidateOrderNumber =
          attempt === 0 && hooks?.overrideOrderNumberOnce
            ? hooks.overrideOrderNumberOnce
            : generateHumanOrderNumber(now, settings.timeZone);

        const orderRes = await createOrderDocument(
          {
            _id: orderId,
            orderNumber: candidateOrderNumber,
            customerId: user._id,
            idempotencyKey,
            payloadHash,
            quoteFingerprint: evaluated.quote.quoteFingerprint,
            settingsVersion: evaluated.quote.settingsVersion,
            customerName: user.name,
            contactPhone: evaluated.quote.contactPhone,
            orderStatus: 'Pending',
            paymentMethod: evaluated.quote.paymentMethod,
            paymentStatus: 'Pending',
            currency: evaluated.quote.pricing.currency,
            timeZone: evaluated.quote.pricing.timeZone,
            deliveryAddress: evaluated.quote.deliveryAddress,
            deliveryLocation: evaluated.quote.deliveryLocation,
            serviceability: {
              distanceMeters: evaluated.quote.serviceability.distanceMeters,
              radiusMeters: evaluated.quote.serviceability.radiusMeters,
            },
            items: orderItemsSnapshot,
            pricing: {
              subtotalMinor: evaluated.quote.pricing.subtotalMinor,
              originalSubtotalMinor:
                evaluated.quote.pricing.originalSubtotalMinor ??
                evaluated.quote.pricing.subtotalMinor,
              productDiscountMinor: evaluated.quote.pricing.productDiscountMinor ?? 0,
              globalOfferId: evaluated.quote.pricing.globalOfferId ?? null,
              globalOfferName: evaluated.quote.pricing.globalOfferName ?? null,
              globalDiscountMinor: evaluated.quote.pricing.globalDiscountMinor ?? 0,
              couponId: evaluated.quote.pricing.couponId ?? null,
              couponCode: evaluated.quote.pricing.couponCode ?? null,
              couponDiscountMinor: evaluated.quote.pricing.couponDiscountMinor ?? 0,
              totalDiscountMinor: evaluated.quote.pricing.totalDiscountMinor ?? 0,
              deliveryFeeMinor: evaluated.quote.pricing.deliveryFeeMinor,
              taxMinor: evaluated.quote.pricing.taxMinor,
              totalMinor: evaluated.quote.pricing.totalMinor,
              minimumSubtotalMinor: evaluated.quote.pricing.minimumSubtotalMinor,
              freeDeliveryThresholdMinor: evaluated.quote.pricing.freeDeliveryThresholdMinor,
              qualifiesForFreeDelivery: evaluated.quote.pricing.qualifiesForFreeDelivery,
              taxPolicyVersion: evaluated.quote.pricing.taxPolicyVersion,
            },
            reservationId,
            reservationExpiresAt,
            paymentAttemptId,
            courierPayoutMinor: settings.courierPayoutMinor,
            placedAt: now,
          },
          session,
        );

        if (orderRes.created) {
          createdOrder = orderRes.record;
          break;
        }

        if (orderRes.reason === 'DUPLICATE_IDEMPOTENCY_KEY') {
          const racedOrder = await findOrderByCustomerAndIdempotencyKey(
            user._id,
            idempotencyKey,
            session,
          );
          if (racedOrder && racedOrder.payloadHash === payloadHash) {
            const bundle = await hydrateOrderBundleResult(racedOrder, session);
            output = { result: bundle, replayed: true };
            return;
          }
          throw new CheckoutDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'This Idempotency-Key was already used for another order request.',
          });
        }
      }

      if (!createdOrder) {
        throw new CheckoutDomainError({
          httpStatus: 503,
          code: 'TEMPORARY_UNAVAILABLE',
          message: 'Unable to allocate a unique order reference. Please retry.',
        });
      }

      const createdReservation = await createInventoryReservationDocument(
        {
          _id: reservationId,
          orderId: createdOrder._id,
          customerId: user._id,
          items: reservationItems,
          reservationMinutes: settings.reservationMinutes,
          expiresAt: reservationExpiresAt,
        },
        session,
      );

      const createdPaymentAttempt = await createPaymentAttemptDocument(
        {
          _id: paymentAttemptId,
          orderId: createdOrder._id,
          customerId: user._id,
          attemptNumber: 1,
          isPrimary: false,
          provider: evaluated.quote.paymentMethod,
          method: evaluated.quote.paymentMethod,
          status: 'Pending',
          amountMinor: createdOrder.pricing.totalMinor,
          currency: createdOrder.currency,
          idempotencyKey,
          providerIdempotencyKey,
          checkoutUrl: null,
          expiresAt: isStripeMethod ? reservationExpiresAt : null,
          sessionExpiresAt: isStripeMethod ? reservationExpiresAt : null,
        },
        session,
      );

      if (isStripeMethod && providerIdempotencyKey) {
        await enqueueOperationJob(
          {
            jobType: 'PaymentSessionCreate',
            operationKey: `payment-session-create:${createdPaymentAttempt._id.toHexString()}`,
            aggregateType: 'PaymentAttempt',
            aggregateId: createdPaymentAttempt._id.toHexString(),
            payload: {
              orderId: createdOrder._id.toHexString(),
              paymentAttemptId: createdPaymentAttempt._id.toHexString(),
              providerIdempotencyKey,
            },
          },
          session,
        );
      }

      const historyRes = await appendOrderStatusHistory(
        {
          orderId: createdOrder._id,
          fromStatus: null,
          toStatus: 'Pending',
          actorType: 'User',
          actorId: user._id,
          reason: isStripeMethod
            ? 'Order placed with Stripe online checkout; stock reserved pending payment verification.'
            : 'Order placed with Cash on Delivery; stock reserved.',
          operationKey: `order-status:${createdOrder._id.toHexString()}:0`,
          occurredAt: now,
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: user._id.toHexString(),
          action: 'order.created',
          entityType: 'Order',
          entityId: createdOrder._id.toHexString(),
          after: {
            orderNumber: createdOrder.orderNumber,
            orderStatus: createdOrder.orderStatus,
            paymentMethod: createdOrder.paymentMethod,
            paymentStatus: createdOrder.paymentStatus,
            totalMinor: createdOrder.pricing.totalMinor,
            currency: createdOrder.currency,
            itemCount: createdOrder.items.length,
            settingsVersion: createdOrder.settingsVersion,
          },
          reason: isStripeMethod
            ? 'Stripe checkout order placed awaiting payment'
            : 'Cash on Delivery order placed',
          correlationId: ctx.correlationId,
          operationKey: `order-create:${createdOrder._id.toHexString()}`,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-created:${createdOrder._id.toHexString()}`,
          eventType: 'orders.created',
          aggregateType: 'Order',
          aggregateId: createdOrder._id.toHexString(),
          aggregateVersion: createdOrder.version,
          audience: {
            kind: 'user',
            userIds: [user._id.toHexString()],
          },
          payload: {
            orderId: createdOrder._id.toHexString(),
            orderNumber: createdOrder.orderNumber,
            orderStatus: createdOrder.orderStatus,
            paymentMethod: createdOrder.paymentMethod,
            paymentStatus: createdOrder.paymentStatus,
            currency: createdOrder.currency,
            totalMinor: createdOrder.pricing.totalMinor,
            reservationExpiresAt: createdOrder.reservationExpiresAt.toISOString(),
          },
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();

      const orderDto = toOrderDetailDto(createdOrder, createdReservation, createdPaymentAttempt, [
        historyRes.record,
      ]);
      const paymentDto = toOrderPaymentSummaryDto(createdPaymentAttempt, createdOrder);

      output = {
        result: CreateOrderResultDtoSchema.parse({
          order: orderDto,
          payment: paymentDto,
        }),
        replayed: false,
      };
    });
  } catch (error: unknown) {
    // Handle rare race where two parallel calls with the same (customerId, idempotencyKey)
    // slipped past the initial read before committing
    if (!(error instanceof CheckoutDomainError)) {
      const racedOrder = await findOrderByCustomerAndIdempotencyKey(customerObjId, idempotencyKey);
      if (racedOrder) {
        if (racedOrder.payloadHash !== payloadHash) {
          throw new CheckoutDomainError({
            httpStatus: 409,
            code: 'IDEMPOTENCY_CONFLICT',
            message: 'This Idempotency-Key was already used for a different order payload.',
          });
        }
        const bundle = await hydrateOrderBundleResult(racedOrder);
        return { result: bundle, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Order creation transaction completed without producing an output.');
  }

  // Outside transaction: for Stripe orders with no Checkout URL yet, synchronously initiate
  // the Stripe Checkout Session (best-effort; PaymentSessionCreate OperationJob guarantees
  // durable retry if Stripe is temporarily unreachable).
  if (
    output.result.order.paymentMethod === 'stripe' &&
    output.result.order.orderStatus === 'Pending' &&
    output.result.order.paymentStatus !== 'Paid' &&
    !output.result.payment.checkoutUrl &&
    ctx.stripeGateway &&
    ctx.appOrigin &&
    now.getTime() <= new Date(output.result.order.reservation.expiresAt).getTime()
  ) {
    const sessionRes = await createStripeCheckoutSessionForAttempt({
      paymentAttemptId: output.result.payment.paymentAttemptId,
      appOrigin: ctx.appOrigin,
      gateway: ctx.stripeGateway,
      now,
    }).catch(() => null);

    if (sessionRes?.checkoutUrl) {
      const refreshedOrder = await findOrderByIdLean(output.result.order.id);
      if (refreshedOrder) {
        const refreshedBundle = await hydrateOrderBundleResult(refreshedOrder);
        output = {
          result: refreshedBundle,
          replayed: output.replayed,
        };
      }
    }
  }

  return output;
}

export const createCodOrder = createCheckoutOrder;

/**
 * API-035 GET /api/orders
 * Customer-scoped paginated order summary history with store time-zone calendar filters.
 */
export async function listCustomerOrdersService(
  customerId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: OrderSummaryDto[]; meta: PaginationMeta }> {
  const user = await loadActiveCustomerActor(customerId);

  const parsed = OrdersListQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new CheckoutDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Order filter parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { timeZone } = await resolveStoreDisplayConfig();

  let startUtc: Date | undefined;
  let endUtc: Date | undefined;
  try {
    const range = convertCalendarDateRangeToUtcBounds(query.from, query.to, timeZone);
    startUtc = range.startUtc;
    endUtc = range.endUtc;
  } catch (err: unknown) {
    throw new CheckoutDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: err instanceof Error ? err.message : 'Date range is invalid.',
    });
  }

  const filterDigest = computeOrderFilterDigest({
    customerId: user._id.toHexString(),
    orderStatus: query.orderStatus ?? '',
    paymentStatus: query.paymentStatus ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeOrderCursor(query.cursor, filterDigest) : undefined;

  const result = await listCustomerOrders({
    customerId: user._id,
    ...(query.orderStatus ? { orderStatus: query.orderStatus } : {}),
    ...(query.paymentStatus ? { paymentStatus: query.paymentStatus } : {}),
    ...(startUtc ? { startUtc } : {}),
    ...(endUtc ? { endUtc } : {}),
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodeOrderCursor({ createdAt: last.createdAt, id: last._id }, filterDigest)
      : null;

  return {
    items: result.items.map(toOrderSummaryDto),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-036 GET /api/orders/:id
 * Strictly customer-scoped immutable receipt detail. Invalid IDs or another customer's order
 * return 404 NOT_FOUND without leaking cross-account data.
 */
export async function getCustomerOrderDetailService(
  customerId: string,
  rawOrderId: string,
): Promise<OrderDetailDto> {
  const user = await loadActiveCustomerActor(customerId);
  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new CheckoutDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const order = await findOrderByIdForCustomerLean(parsedOrderId.data, user._id);
  if (!order) {
    throw new CheckoutDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const bundle = await hydrateOrderBundleResult(order);
  return bundle.order;
}

export interface ReservationExpiryRunReport {
  scanned: number;
  released: number;
  skipped: number;
}

/**
 * Background reservation expiry sweep executed by `apps/realtime`.
 * Idempotently transitions overdue Active reservations -> Released, releases `GroceryItem.reserved`
 * without mutating `onHand`, cancels `Pending` orders, expires `Pending` payment attempts,
 * and records `Release` ledger + `OrderStatusHistory` + `AuditLog` + `EventOutbox` entries atomically.
 */
export async function expireDueReservations(
  options: {
    now?: Date;
    limit?: number;
    correlationId?: CorrelationId;
  } = {},
): Promise<ReservationExpiryRunReport> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 50;
  const dueReservations = await listDueActiveReservations(now, limit);

  let released = 0;
  let skipped = 0;

  for (const candidate of dueReservations) {
    let releasedInTx = false;

    await withTransaction(async (session) => {
      const transitionedReservation = await releaseActiveReservationAtomic(
        candidate._id,
        now,
        session,
      );
      if (!transitionedReservation) {
        return;
      }

      const sortedItems = [...transitionedReservation.items].sort((a, b) =>
        a.productId.toHexString().localeCompare(b.productId.toHexString()),
      );

      for (const item of sortedItems) {
        const releaseOutcome = await releaseGroceryItemReservedAtomic({
          productId: item.productId,
          quantity: item.quantity,
          session,
        });

        if (!releaseOutcome.released) {
          throw new Error(
            `Failed to release reserved stock for product ${item.productId.toHexString()}: ${releaseOutcome.reason}`,
          );
        }

        await appendInventoryMovement(
          {
            productId: item.productId,
            orderId: transitionedReservation.orderId,
            reservationId: transitionedReservation._id,
            type: 'Release',
            onHandDelta: 0,
            reservedDelta: -item.quantity,
            onHandAfter: releaseOutcome.item.onHand,
            reservedAfter: releaseOutcome.item.reserved,
            operationKey: `release:${transitionedReservation.orderId.toHexString()}:${transitionedReservation._id.toHexString()}:${item.productId.toHexString()}`,
            actorType: 'System',
            actorId: null,
            reason: RESERVATION_EXPIRY_REASON,
            occurredAt: now,
          },
          session,
        );
      }

      const cancelledOrder = await cancelPendingOrderOnExpiryAtomic(
        transitionedReservation.orderId,
        now,
        RESERVATION_EXPIRY_REASON,
        session,
      );

      if (cancelledOrder) {
        await expirePendingPaymentAttemptAtomic(cancelledOrder.paymentAttemptId, session);

        await appendOrderStatusHistory(
          {
            orderId: cancelledOrder._id,
            fromStatus: 'Pending',
            toStatus: 'Cancelled',
            actorType: 'System',
            actorId: null,
            reason: RESERVATION_EXPIRY_REASON,
            operationKey: `order-expire:${cancelledOrder._id.toHexString()}:${transitionedReservation._id.toHexString()}`,
            occurredAt: now,
          },
          session,
        );

        await appendAuditLog(
          {
            actorType: 'System',
            actorId: null,
            action: 'order.reservation_expired',
            entityType: 'Order',
            entityId: cancelledOrder._id.toHexString(),
            before: {
              orderStatus: 'Pending',
              reservationStatus: 'Active',
            },
            after: {
              orderStatus: cancelledOrder.orderStatus,
              reservationStatus: transitionedReservation.status,
            },
            reason: RESERVATION_EXPIRY_REASON,
            correlationId:
              options.correlationId ?? `expire-${transitionedReservation._id.toHexString()}`,
            operationKey: `order-expire-audit:${cancelledOrder._id.toHexString()}:${transitionedReservation._id.toHexString()}`,
            occurredAt: now,
          },
          session,
        );

        await enqueueEventOutbox(
          {
            eventId: `order-expired:${cancelledOrder._id.toHexString()}:v${cancelledOrder.version}`,
            eventType: 'orders.reservation_expired',
            aggregateType: 'Order',
            aggregateId: cancelledOrder._id.toHexString(),
            aggregateVersion: cancelledOrder.version,
            audience: {
              kind: 'user',
              userIds: [cancelledOrder.customerId.toHexString()],
            },
            payload: {
              orderId: cancelledOrder._id.toHexString(),
              orderNumber: cancelledOrder.orderNumber,
              orderStatus: cancelledOrder.orderStatus,
              paymentStatus: cancelledOrder.paymentStatus,
            },
          },
          session,
        );

        await createPersistentNotificationWithOutbox(
          {
            userId: cancelledOrder.customerId,
            type: 'orders.reservation_expired',
            title: `Order ${cancelledOrder.orderNumber} reservation expired`,
            body: `Order ${cancelledOrder.orderNumber} was cancelled because payment was not completed before the reservation window expired.`,
            resourceType: 'Order',
            resourceId: cancelledOrder._id,
            eventId: `order-expired:${cancelledOrder._id.toHexString()}:v${cancelledOrder.version}`,
          },
          session,
        );
      }

      releasedInTx = true;
    });

    if (releasedInTx) {
      released += 1;
    } else {
      skipped += 1;
    }
  }

  return {
    scanned: dueReservations.length,
    released,
    skipped,
  };
}
