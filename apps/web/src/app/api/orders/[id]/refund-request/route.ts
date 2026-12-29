import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CreateRefundRequestInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import {
  createCustomerRefundRequest,
  getCustomerOrderRefundContext,
} from '@quickcart/domain';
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
 * API-092: GET/POST /api/orders/[id]/refund-request — customer refund eligibility,
 * history, and manual refund request submission for their own order.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { id } = await context.params;
    await ensureIdentityDbAndContext(correlationId);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const result = await getCustomerOrderRefundContext(session.userId, id);
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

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
      allowedRoles: ['customer'],
    });
    const input = await parseJsonBody(request, CreateRefundRequestInputSchema);
    const created = await createCustomerRefundRequest(
      session.userId,
      id,
      input,
      buildRefundRequestContext(env, correlationId),
    );
    return buildIdentityJsonResponse(created, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
