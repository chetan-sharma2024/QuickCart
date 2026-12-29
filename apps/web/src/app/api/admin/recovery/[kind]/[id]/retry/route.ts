import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  RecoveryRetryInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { retryAdminRecoveryWorkService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildRecoveryCommandContext,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AdminRecoveryRetryRouteContext {
  params: Promise<{ kind: string; id: string }>;
}

/**
 * API-075 POST /api/admin/recovery/:kind/:id/retry
 * Safely requeues eligible failed/dead-letter/expired-lease OperationJob, EventOutbox,
 * or WebhookEvent items (202 Accepted) while preserving business idempotency keys.
 */
export async function POST(request: NextRequest, context: AdminRecoveryRetryRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { kind, id } = await context.params;
    const input = await parseJsonBody(request, RecoveryRetryInputSchema);
    const outcome = await retryAdminRecoveryWorkService(
      session.userId,
      kind,
      id,
      input,
      buildRecoveryCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/admin/recovery');
      revalidatePath('/admin/audit');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
