import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getOrderPaymentStatusService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface OrderPaymentRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-038 GET /api/orders/:id/payment
 * Customer-owned payment attempt, checkout session URL (when open), and refund visibility.
 */
export async function GET(request: NextRequest, context: OrderPaymentRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const state = await getOrderPaymentStatusService(session.userId, id);
    return buildIdentityJsonResponse(state, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
