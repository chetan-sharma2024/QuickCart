import type { NextRequest } from 'next/server';
import {
  ApproveRefundRequestInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import {
  approveOrRefundManualRequest,
  isStripeProviderReady,
  type StripeRefundAdapter,
} from '@quickcart/domain';
import Stripe from 'stripe';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildRefundRequestContext,
  ensureIdentityDbAndContext,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function buildOptionalStripeRefundAdapter(
  secretKey?: string,
  webhookSecret?: string,
): StripeRefundAdapter | null {
  const trimmedKey = secretKey?.trim() ?? '';
  if (
    !trimmedKey.startsWith('sk_test_') ||
    !isStripeProviderReady({
      stripeSecretKey: trimmedKey,
      stripeWebhookSecret: webhookSecret,
    })
  ) {
    return null;
  }
  const client = new Stripe(trimmedKey);
  return {
    async createRefund(input) {
      const created = await client.refunds.create(
        {
          ...(input.paymentIntentId
            ? { payment_intent: input.paymentIntentId }
            : input.chargeId
              ? { charge: input.chargeId }
              : {}),
          amount: input.amountMinor,
          reason: 'requested_by_customer',
          metadata: {
            source: 'quickcart_manual_refund',
            note: input.reason.slice(0, 200),
          },
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return { refundId: created.id };
    },
  };
}

/**
 * API-094: POST /api/admin/refund-requests/[id]/approve — admin approves or marks
 * a manual refund request as Refunded (100% manual, optimistic version check,
 * Payment Ledger M12 recording for Stripe & COD).
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { id } = await context.params;
    await ensureIdentityDbAndContext(correlationId);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, ApproveRefundRequestInputSchema);
    const stripeAdapter = buildOptionalStripeRefundAdapter(
      env.STRIPE_SECRET_KEY,
      env.STRIPE_WEBHOOK_SECRET,
    );
    const updated = await approveOrRefundManualRequest(
      session.userId,
      id,
      input,
      buildRefundRequestContext(env, correlationId),
      stripeAdapter,
    );
    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
