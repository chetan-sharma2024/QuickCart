import crypto from 'node:crypto';
import Stripe from 'stripe';

export const DEFAULT_STRIPE_API_VERSION = '2026-11-18.endive';

export interface StripeGatewayConfig {
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
  apiVersion?: string;
  requireTestMode?: boolean;
}

export class StripeGatewayError extends Error {
  public readonly code:
    | 'PROVIDER_NOT_READY'
    | 'INVALID_SIGNATURE'
    | 'PROVIDER_LIVEMODE_REJECTED'
    | 'PROVIDER_UNAVAILABLE'
    | 'PROVIDER_REJECTED';
  public readonly retryable: boolean;

  public constructor(options: {
    code:
      | 'PROVIDER_NOT_READY'
      | 'INVALID_SIGNATURE'
      | 'PROVIDER_LIVEMODE_REJECTED'
      | 'PROVIDER_UNAVAILABLE'
      | 'PROVIDER_REJECTED';
    message: string;
    retryable: boolean;
  }) {
    super(options.message);
    this.name = 'StripeGatewayError';
    this.code = options.code;
    this.retryable = options.retryable;
  }
}

export interface StripeSessionLineItemInput {
  name: string;
  unit: string;
  unitPriceMinor: number;
  quantity: number;
}

export interface CreateStripeCheckoutSessionInput {
  orderId: string;
  orderNumber: string;
  paymentAttemptId: string;
  attemptNumber: number;
  customerId: string;
  customerEmail?: string;
  currency: string;
  totalMinor: number;
  deliveryFeeMinor: number;
  taxMinor: number;
  items: StripeSessionLineItemInput[];
  expiresAtUnixSec: number;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}

export interface VerifiedStripeCheckoutSession {
  id: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired' | null;
  paymentStatus: 'paid' | 'unpaid' | 'no_payment_required';
  paymentIntentId: string | null;
  paymentIntentStatus: string | null;
  chargeId: string | null;
  amountTotal: number | null;
  currency: string | null;
  livemode: boolean;
  expiresAtUnixSec: number | null;
  metadata: Record<string, string>;
}

export interface VerifiedStripePaymentIntent {
  id: string;
  status: string;
  amount: number;
  amountReceived: number;
  currency: string;
  latestChargeId: string | null;
  livemode: boolean;
  metadata: Record<string, string>;
}

export interface CreateStripeRefundInput {
  paymentIntentId?: string;
  chargeId?: string;
  amountMinor: number;
  reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  metadata: Record<string, string>;
  idempotencyKey: string;
}

export interface VerifiedStripeRefund {
  id: string;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'requires_action' | null;
  amount: number;
  currency: string;
  paymentIntentId: string | null;
  chargeId: string | null;
  failureReason: string | null;
  livemode: boolean;
  metadata: Record<string, string>;
}

export interface VerifiedStripeWebhookEvent {
  id: string;
  type: string;
  apiVersion: string | null;
  livemode: boolean;
  createdUnixSec: number;
  objectType: string;
  objectId: string | null;
  sessionId: string | null;
  paymentIntentId: string | null;
  chargeId: string | null;
  refundId: string | null;
  orderId: string | null;
  paymentAttemptId: string | null;
  refundMetaId: string | null;
  amountMinor: number | null;
  currency: string | null;
  paymentStatus: string | null;
  status: string | null;
  failureReason: string | null;
  payloadDigest: string;
}

export interface StripePaymentTransport {
  isApiConfigured(): boolean;
  isWebhookConfigured(): boolean;
  createCheckoutSession(
    input: CreateStripeCheckoutSessionInput,
  ): Promise<VerifiedStripeCheckoutSession>;
  retrieveCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession>;
  expireCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession>;
  retrievePaymentIntent(paymentIntentId: string): Promise<VerifiedStripePaymentIntent>;
  createRefund(input: CreateStripeRefundInput): Promise<VerifiedStripeRefund>;
  retrieveRefund(refundId: string): Promise<VerifiedStripeRefund>;
  verifyWebhookEvent(
    rawBody: Uint8Array | string,
    signatureHeader: string,
  ): VerifiedStripeWebhookEvent;
}

function normalizeMetadataRecord(
  metadata: Stripe.Metadata | null | undefined,
): Record<string, string> {
  if (!metadata) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

function classifyStripeSdkError(
  error: unknown,
  fallbackCode: 'PROVIDER_UNAVAILABLE' | 'PROVIDER_REJECTED',
): StripeGatewayError {
  if (error instanceof StripeGatewayError) {
    return error;
  }
  const stripeErr = error as {
    type?: string;
    code?: string;
    statusCode?: number;
    message?: string;
  };
  const statusCode = typeof stripeErr?.statusCode === 'number' ? stripeErr.statusCode : 500;
  const errType = typeof stripeErr?.type === 'string' ? stripeErr.type : '';
  const msg =
    typeof stripeErr?.message === 'string' && stripeErr.message.trim().length > 0
      ? stripeErr.message.trim().slice(0, 240)
      : 'Stripe payment provider request failed.';

  if (
    errType === 'StripeConnectionError' ||
    errType === 'StripeAPIError' ||
    errType === 'StripeRateLimitError' ||
    statusCode >= 500 ||
    statusCode === 429
  ) {
    return new StripeGatewayError({
      code: 'PROVIDER_UNAVAILABLE',
      message: msg,
      retryable: true,
    });
  }

  return new StripeGatewayError({
    code: fallbackCode,
    message: msg,
    retryable: false,
  });
}

function mapCheckoutSession(
  session: Stripe.Checkout.Session,
  requireTestMode: boolean,
): VerifiedStripeCheckoutSession {
  if (requireTestMode && session.livemode) {
    throw new StripeGatewayError({
      code: 'PROVIDER_LIVEMODE_REJECTED',
      message: 'Live-mode Stripe sessions are rejected in QuickCart Stage 08 test mode.',
      retryable: false,
    });
  }

  let paymentIntentId: string | null = null;
  let paymentIntentStatus: string | null = null;
  let chargeId: string | null = null;

  if (typeof session.payment_intent === 'string') {
    paymentIntentId = session.payment_intent;
  } else if (session.payment_intent && typeof session.payment_intent === 'object') {
    paymentIntentId = session.payment_intent.id;
    paymentIntentStatus = session.payment_intent.status;
    if (typeof session.payment_intent.latest_charge === 'string') {
      chargeId = session.payment_intent.latest_charge;
    } else if (
      session.payment_intent.latest_charge &&
      typeof session.payment_intent.latest_charge === 'object'
    ) {
      chargeId = session.payment_intent.latest_charge.id;
    }
  }

  const normalizedStatus: VerifiedStripeCheckoutSession['status'] =
    session.status === 'open'
      ? 'open'
      : session.status === 'complete'
        ? 'complete'
        : session.status === 'expired'
          ? 'expired'
          : null;
  const normalizedPaymentStatus: VerifiedStripeCheckoutSession['paymentStatus'] =
    session.payment_status === 'paid'
      ? 'paid'
      : session.payment_status === 'no_payment_required'
        ? 'no_payment_required'
        : 'unpaid';

  return {
    id: session.id,
    url: session.url ?? null,
    status: normalizedStatus,
    paymentStatus: normalizedPaymentStatus,
    paymentIntentId,
    paymentIntentStatus,
    chargeId,
    amountTotal: typeof session.amount_total === 'number' ? session.amount_total : null,
    currency: typeof session.currency === 'string' ? session.currency.toUpperCase() : null,
    livemode: Boolean(session.livemode),
    expiresAtUnixSec: typeof session.expires_at === 'number' ? session.expires_at : null,
    metadata: normalizeMetadataRecord(session.metadata),
  };
}

function mapPaymentIntent(
  pi: Stripe.PaymentIntent,
  requireTestMode: boolean,
): VerifiedStripePaymentIntent {
  if (requireTestMode && pi.livemode) {
    throw new StripeGatewayError({
      code: 'PROVIDER_LIVEMODE_REJECTED',
      message: 'Live-mode Stripe payment intents are rejected in Stage 08 test mode.',
      retryable: false,
    });
  }

  let latestChargeId: string | null = null;
  if (typeof pi.latest_charge === 'string') {
    latestChargeId = pi.latest_charge;
  } else if (pi.latest_charge && typeof pi.latest_charge === 'object') {
    latestChargeId = pi.latest_charge.id;
  }

  return {
    id: pi.id,
    status: pi.status,
    amount: pi.amount,
    amountReceived: pi.amount_received,
    currency: pi.currency.toUpperCase(),
    latestChargeId,
    livemode: Boolean(pi.livemode),
    metadata: normalizeMetadataRecord(pi.metadata),
  };
}

function mapRefund(refund: Stripe.Refund, requireTestMode: boolean): VerifiedStripeRefund {
  const chargeId =
    typeof refund.charge === 'string'
      ? refund.charge
      : refund.charge && typeof refund.charge === 'object'
        ? refund.charge.id
        : null;
  const paymentIntentId =
    typeof refund.payment_intent === 'string'
      ? refund.payment_intent
      : refund.payment_intent && typeof refund.payment_intent === 'object'
        ? refund.payment_intent.id
        : null;

  const statusNormalized =
    refund.status === 'pending' ||
    refund.status === 'succeeded' ||
    refund.status === 'failed' ||
    refund.status === 'canceled' ||
    refund.status === 'requires_action'
      ? refund.status
      : null;

  const isLiveMode =
    typeof (refund as { livemode?: unknown }).livemode === 'boolean'
      ? Boolean((refund as { livemode?: boolean }).livemode)
      : false;

  if (requireTestMode && isLiveMode) {
    throw new StripeGatewayError({
      code: 'PROVIDER_LIVEMODE_REJECTED',
      message: 'Live-mode Stripe refunds are rejected in Stage 08 test mode.',
      retryable: false,
    });
  }

  return {
    id: refund.id,
    status: statusNormalized,
    amount: refund.amount,
    currency: refund.currency.toUpperCase(),
    paymentIntentId,
    chargeId,
    failureReason: refund.failure_reason ?? null,
    livemode: isLiveMode,
    metadata: normalizeMetadataRecord(refund.metadata),
  };
}

export function extractAllowlistedWebhookSummary(
  event: Stripe.Event,
  payloadDigest: string,
): VerifiedStripeWebhookEvent {
  const obj = event.data.object as unknown as Record<string, unknown>;
  const objectType = typeof obj?.object === 'string' ? obj.object : 'unknown';
  const objectId = typeof obj?.id === 'string' ? obj.id : null;
  const metadata =
    obj?.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
      ? (obj.metadata as Record<string, unknown>)
      : {};

  const orderId = typeof metadata.orderId === 'string' ? metadata.orderId : null;
  const paymentAttemptId =
    typeof metadata.paymentAttemptId === 'string' ? metadata.paymentAttemptId : null;
  const refundMetaId = typeof metadata.refundId === 'string' ? metadata.refundId : null;

  let sessionId: string | null = null;
  let paymentIntentId: string | null = null;
  let chargeId: string | null = null;
  let refundId: string | null = null;

  if (objectType === 'checkout.session') {
    sessionId = objectId;
    if (typeof obj.payment_intent === 'string') {
      paymentIntentId = obj.payment_intent;
    }
  } else if (objectType === 'payment_intent') {
    paymentIntentId = objectId;
    if (typeof obj.latest_charge === 'string') {
      chargeId = obj.latest_charge;
    }
  } else if (objectType === 'charge') {
    chargeId = objectId;
    if (typeof obj.payment_intent === 'string') {
      paymentIntentId = obj.payment_intent;
    }
  } else if (objectType === 'refund') {
    refundId = objectId;
    if (typeof obj.payment_intent === 'string') {
      paymentIntentId = obj.payment_intent;
    }
    if (typeof obj.charge === 'string') {
      chargeId = obj.charge;
    }
  }

  const rawAmount =
    typeof obj?.amount_total === 'number'
      ? obj.amount_total
      : typeof obj?.amount === 'number'
        ? obj.amount
        : null;

  return {
    id: event.id,
    type: event.type,
    apiVersion: event.api_version ?? null,
    livemode: Boolean(event.livemode),
    createdUnixSec: event.created,
    objectType,
    objectId,
    sessionId,
    paymentIntentId,
    chargeId,
    refundId,
    orderId,
    paymentAttemptId,
    refundMetaId,
    amountMinor: rawAmount,
    currency: typeof obj?.currency === 'string' ? obj.currency.toUpperCase() : null,
    paymentStatus: typeof obj?.payment_status === 'string' ? obj.payment_status : null,
    status: typeof obj?.status === 'string' ? obj.status : null,
    failureReason: typeof obj?.failure_reason === 'string' ? obj.failure_reason : null,
    payloadDigest,
  };
}

export function createStripePaymentGateway(config: StripeGatewayConfig): StripePaymentTransport {
  const secretKey = config.stripeSecretKey?.trim() ?? '';
  const webhookSecret = config.stripeWebhookSecret?.trim() ?? '';
  const apiVersion = (config.apiVersion?.trim() ||
    DEFAULT_STRIPE_API_VERSION) as Stripe.LatestApiVersion;
  const requireTestMode = config.requireTestMode ?? true;

  const client =
    secretKey.length > 0
      ? new Stripe(secretKey, {
          apiVersion,
          maxNetworkRetries: 1,
          timeout: 15_000,
        })
      : null;

  const requireClient = (): Stripe => {
    if (!client) {
      throw new StripeGatewayError({
        code: 'PROVIDER_NOT_READY',
        message: 'Stripe API secret key is not configured on the server.',
        retryable: false,
      });
    }
    return client;
  };

  return {
    isApiConfigured: () => client !== null,
    isWebhookConfigured: () => webhookSecret.length > 0,

    async createCheckoutSession(
      input: CreateStripeCheckoutSessionInput,
    ): Promise<VerifiedStripeCheckoutSession> {
      const stripe = requireClient();
      const currencyLower = input.currency.toLowerCase();

      const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = input.items.map((item) => ({
        quantity: item.quantity,
        price_data: {
          currency: currencyLower,
          unit_amount: item.unitPriceMinor,
          product_data: {
            name: `${item.name} (${item.unit})`.slice(0, 120),
          },
        },
      }));

      if (input.deliveryFeeMinor > 0) {
        lineItems.push({
          quantity: 1,
          price_data: {
            currency: currencyLower,
            unit_amount: input.deliveryFeeMinor,
            product_data: {
              name: 'Delivery fee',
            },
          },
        });
      }

      if (input.taxMinor > 0) {
        lineItems.push({
          quantity: 1,
          price_data: {
            currency: currencyLower,
            unit_amount: input.taxMinor,
            product_data: {
              name: 'Tax',
            },
          },
        });
      }

      // Stripe requires Checkout Session expires_at to be at least 30 minutes from now,
      // up to 24 hours; we still enforce QuickCart's stricter reservationExpiresAt server-side.
      const minStripeExpiresAtUnix = Math.floor(Date.now() / 1000) + 30 * 60 + 30;
      const effectiveStripeExpiresAt = Math.max(input.expiresAtUnixSec, minStripeExpiresAtUnix);

      try {
        const session = await stripe.checkout.sessions.create(
          {
            mode: 'payment',
            line_items: lineItems,
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
            client_reference_id: input.orderId,
            ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
            expires_at: effectiveStripeExpiresAt,
            metadata: {
              orderId: input.orderId,
              orderNumber: input.orderNumber,
              paymentAttemptId: input.paymentAttemptId,
              attemptNumber: String(input.attemptNumber),
              customerId: input.customerId,
            },
            payment_intent_data: {
              metadata: {
                orderId: input.orderId,
                orderNumber: input.orderNumber,
                paymentAttemptId: input.paymentAttemptId,
                attemptNumber: String(input.attemptNumber),
                customerId: input.customerId,
              },
            },
          },
          {
            idempotencyKey: input.idempotencyKey,
          },
        );
        return mapCheckoutSession(session, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    async retrieveCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession> {
      const stripe = requireClient();
      try {
        const session = await stripe.checkout.sessions.retrieve(sessionId, {
          expand: ['payment_intent'],
        });
        return mapCheckoutSession(session, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    async expireCheckoutSession(sessionId: string): Promise<VerifiedStripeCheckoutSession> {
      const stripe = requireClient();
      try {
        const session = await stripe.checkout.sessions.expire(sessionId);
        return mapCheckoutSession(session, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    async retrievePaymentIntent(paymentIntentId: string): Promise<VerifiedStripePaymentIntent> {
      const stripe = requireClient();
      try {
        const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
          expand: ['latest_charge'],
        });
        return mapPaymentIntent(pi, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    async createRefund(input: CreateStripeRefundInput): Promise<VerifiedStripeRefund> {
      const stripe = requireClient();
      if (!input.paymentIntentId && !input.chargeId) {
        throw new StripeGatewayError({
          code: 'PROVIDER_REJECTED',
          message: 'Refund requires either paymentIntentId or chargeId.',
          retryable: false,
        });
      }

      try {
        const refund = await stripe.refunds.create(
          {
            ...(input.paymentIntentId
              ? { payment_intent: input.paymentIntentId }
              : { charge: input.chargeId }),
            amount: input.amountMinor,
            ...(input.reason ? { reason: input.reason } : {}),
            metadata: input.metadata,
          },
          {
            idempotencyKey: input.idempotencyKey,
          },
        );
        return mapRefund(refund, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    async retrieveRefund(refundId: string): Promise<VerifiedStripeRefund> {
      const stripe = requireClient();
      try {
        const refund = await stripe.refunds.retrieve(refundId);
        return mapRefund(refund, requireTestMode);
      } catch (error: unknown) {
        throw classifyStripeSdkError(error, 'PROVIDER_REJECTED');
      }
    },

    verifyWebhookEvent(
      rawBody: Uint8Array | string,
      signatureHeader: string,
    ): VerifiedStripeWebhookEvent {
      if (webhookSecret.length === 0) {
        throw new StripeGatewayError({
          code: 'PROVIDER_NOT_READY',
          message: 'Stripe webhook signing secret is not configured on the server.',
          retryable: false,
        });
      }

      const rawBuffer =
        typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : Buffer.from(rawBody);
      const payloadDigest = crypto.createHash('sha256').update(rawBuffer).digest('hex');

      const verifierClient =
        client ??
        new Stripe('not_needed_for_signature_check', {
          apiVersion,
        });

      let event: Stripe.Event;
      try {
        event = verifierClient.webhooks.constructEvent(rawBuffer, signatureHeader, webhookSecret);
      } catch {
        throw new StripeGatewayError({
          code: 'INVALID_SIGNATURE',
          message: 'Stripe webhook signature verification failed.',
          retryable: false,
        });
      }

      if (requireTestMode && event.livemode) {
        throw new StripeGatewayError({
          code: 'PROVIDER_LIVEMODE_REJECTED',
          message: 'Live-mode Stripe webhook events are rejected in Stage 08 test mode.',
          retryable: false,
        });
      }

      return extractAllowlistedWebhookSummary(event, payloadDigest);
    },
  };
}
