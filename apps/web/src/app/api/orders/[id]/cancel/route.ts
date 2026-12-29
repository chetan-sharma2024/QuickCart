import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CustomerOrderCancelInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { cancelCustomerOrderService } from '@quickcart/domain';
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

interface CustomerOrderCancelRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-037 POST /api/orders/:id/cancel
 * Customer-initiated atomic order cancellation when pre-assignment and eligible.
 */
export async function POST(request: NextRequest, context: CustomerOrderCancelRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, CustomerOrderCancelInputSchema);
    const outcome = await cancelCustomerOrderService(
      session.userId,
      id,
      input,
      buildOrderOperationsCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
      revalidatePath(`/orders/${id}/payment`);
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/refunds');
      revalidatePath('/admin/payments');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
