import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CourierStartTripInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { startCourierTripService } from '@quickcart/domain';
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

interface CourierStartRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-057 POST /api/delivery/assignments/:id/start
 * Transitions `PickedUp` -> `OutForDelivery` and atomically provisions a protected `DeliveryOtp`.
 */
export async function POST(request: NextRequest, context: CourierStartRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, CourierStartTripInputSchema);
    const outcome = await startCourierTripService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/delivery');
      revalidatePath('/delivery/active');
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${outcome.result.order.id}`);
      revalidatePath('/orders');
      revalidatePath(`/orders/${outcome.result.order.id}`);
      revalidatePath(`/orders/${outcome.result.order.id}/tracking`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
