import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  RegenerateOtpInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { regenerateCustomerOrderOtpService } from '@quickcart/domain';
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

interface RegenerateOrderOtpRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-062 POST /api/orders/:id/otp/regenerate
 * Atomically rotates the delivery verification OTP for the owning customer subject to cooldown and policy caps.
 */
export async function POST(request: NextRequest, context: RegenerateOrderOtpRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, RegenerateOtpInputSchema);
    const outcome = await regenerateCustomerOrderOtpService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );
    return buildIdentityJsonResponse(outcome.result, correlationId, 200, {
      extraHeaders: {
        'X-Server-Time': outcome.serverTime.toISOString(),
        Pragma: 'no-cache',
      },
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
