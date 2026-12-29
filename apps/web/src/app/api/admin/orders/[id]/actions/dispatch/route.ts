import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminDispatchOrderInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { dispatchAdminOrderService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildDispatchCommandContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AdminOrderDispatchRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-046 POST /api/admin/orders/:id/actions/dispatch
 * Creates one open DeliveryAssignment offer attempt for a ReadyForPickup order.
 */
export async function POST(request: NextRequest, context: AdminOrderDispatchRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminDispatchOrderInputSchema);
    const outcome = await dispatchAdminOrderService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/delivery');
      revalidatePath('/delivery/assignments');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, outcome.replayed ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
