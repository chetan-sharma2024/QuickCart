import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminRevokeAssignmentInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { revokeAdminAssignmentService } from '@quickcart/domain';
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

interface AdminOrderRevokeRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-047 POST /api/admin/orders/:id/actions/revoke
 * Cancels a pre-pickup Open or Assigned delivery attempt, clears courier trip lock, and enables redispatch.
 */
export async function POST(request: NextRequest, context: AdminOrderRevokeRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminRevokeAssignmentInputSchema);
    const outcome = await revokeAdminAssignmentService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
      revalidatePath('/delivery');
      revalidatePath('/delivery/assignments');
      revalidatePath('/delivery/active');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
