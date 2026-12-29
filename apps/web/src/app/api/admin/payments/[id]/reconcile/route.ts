import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminPaymentReconcileInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { reconcileAdminPaymentService } from '@quickcart/domain';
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

interface AdminPaymentReconcileRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-073 POST /api/admin/payments/:id/reconcile
 * Queues a durable PaymentReconcile job against Stripe for an ambiguous/stale PaymentAttempt.
 */
export async function POST(request: NextRequest, context: AdminPaymentReconcileRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminPaymentReconcileInputSchema);
    const outcome = await reconcileAdminPaymentService(
      session.userId,
      id,
      input,
      buildAdminPaymentCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/payments');
      revalidatePath('/admin/refunds');
      revalidatePath(`/orders/${outcome.result.payment.orderId}`);
      revalidatePath(`/orders/${outcome.result.payment.orderId}/payment`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
