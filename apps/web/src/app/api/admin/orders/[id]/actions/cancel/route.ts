import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminOrderCancelInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { cancelAdminOrderService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildOrderOperationsCommandContext,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AdminOrderActionRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-048 POST /api/admin/orders/:id/actions/cancel
 * Pre-pickup admin cancellation with mandatory reason, atomic stock release/return, and refund queuing.
 */
export async function POST(request: NextRequest, context: AdminOrderActionRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminOrderCancelInputSchema);
    const outcome = await cancelAdminOrderService(
      session.userId,
      id,
      input,
      buildOrderOperationsCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/refunds');
      revalidatePath('/admin/payments');
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
      revalidatePath(`/orders/${id}/payment`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
