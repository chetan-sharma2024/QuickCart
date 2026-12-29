import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CourierClaimInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { claimCourierAssignmentService } from '@quickcart/domain';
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

interface CourierAssignmentRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-054 POST /api/delivery/assignments/:id/claim
 * Atomically claims one open delivery offer inside a transaction and locks the courier trip.
 */
export async function POST(request: NextRequest, context: CourierAssignmentRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, CourierClaimInputSchema);
    const outcome = await claimCourierAssignmentService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/delivery');
      revalidatePath('/delivery/assignments');
      revalidatePath('/delivery/active');
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${outcome.result.order.id}`);
      revalidatePath('/orders');
      revalidatePath(`/orders/${outcome.result.order.id}`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
