import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getCustomerOrderOtpService } from '@quickcart/domain';
import {
  buildDispatchCommandContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface OrderOtpRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-061 GET /api/orders/:id/otp
 * Decrypts and returns the active delivery handover OTP strictly for the owning customer during OutForDelivery.
 */
export async function GET(request: NextRequest, context: OrderOtpRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const outcome = await getCustomerOrderOtpService(
      session.userId,
      id,
      buildDispatchCommandContext(env, correlationId),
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
