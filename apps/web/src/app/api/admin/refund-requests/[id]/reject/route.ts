import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  RejectRefundRequestInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { rejectManualRefundRequest } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildRefundRequestContext,
  ensureIdentityDbAndContext,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-095: POST /api/admin/refund-requests/[id]/reject — admin rejects a manual
 * refund request with a required explanation note and optimistic version check.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { id } = await context.params;
    await ensureIdentityDbAndContext(correlationId);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, RejectRefundRequestInputSchema);
    const updated = await rejectManualRefundRequest(
      session.userId,
      id,
      input,
      buildRefundRequestContext(env, correlationId),
    );
    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
