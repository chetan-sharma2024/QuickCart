import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminOrderVersionActionInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { confirmAdminOrderService } from '@quickcart/domain';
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
 * API-043 POST /api/admin/orders/:id/actions/confirm
 * Accepts a Pending COD order, commits its active inventory reservation, and writes Commit movements.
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
    const input = await parseJsonBody(request, AdminOrderVersionActionInputSchema);
    const outcome = await confirmAdminOrderService(
      session.userId,
      id,
      input,
      buildOrderOperationsCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/admin/inventory');
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
