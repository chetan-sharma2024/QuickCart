import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  RetryOrderPaymentInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { retryOrderPaymentService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildPaymentCommandContext,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RetryOrderPaymentRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-039 POST /api/orders/:id/retry-payment
 * Starts a new Stripe PaymentAttempt inside an active Pending reservation or switches
 * an unconfirmed Pending COD order to Stripe Online Checkout.
 */
export async function POST(request: NextRequest, context: RetryOrderPaymentRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, RetryOrderPaymentInputSchema);
    const outcome = await retryOrderPaymentService(
      session.userId,
      id,
      input,
      buildPaymentCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
      revalidatePath(`/orders/${id}/payment`);
      revalidatePath('/admin/payments');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
