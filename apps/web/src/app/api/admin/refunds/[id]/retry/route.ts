import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminRefundRetryInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { retryAdminRefundService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildAdminPaymentCommandContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AdminRefundRetryRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-072 POST /api/admin/refunds/:id/retry
 * Retries a RefundFailed full refund obligation with optimistic concurrency and fresh
 * provider idempotency key derivation.
 */
export async function POST(request: NextRequest, context: AdminRefundRetryRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminRefundRetryInputSchema);
    const outcome = await retryAdminRefundService(
      session.userId,
      id,
      input,
      buildAdminPaymentCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/refunds');
      revalidatePath('/admin/payments');
      revalidatePath(`/orders/${outcome.result.refund.orderId}/payment`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
