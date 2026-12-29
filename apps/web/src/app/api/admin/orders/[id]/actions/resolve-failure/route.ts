import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  AdminResolveFailureInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { resolveAdminFailureService } from '@quickcart/domain';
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

interface AdminResolveFailureRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-049 POST /api/admin/orders/:id/actions/resolve-failure
 * Reconciles physical goods custody (`Retry` or `Cancel`), adjusts stock/refund ledgers, and releases courier lock.
 */
export async function POST(request: NextRequest, context: AdminResolveFailureRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, AdminResolveFailureInputSchema);
    const outcome = await resolveAdminFailureService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/dispatch/failures');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${id}`);
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/inventory/history');
      revalidatePath('/admin/refunds');
      revalidatePath('/delivery');
      revalidatePath('/delivery/assignments');
      revalidatePath('/delivery/active');
      revalidatePath('/orders');
      revalidatePath(`/orders/${id}`);
      revalidatePath(`/orders/${id}/tracking`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
