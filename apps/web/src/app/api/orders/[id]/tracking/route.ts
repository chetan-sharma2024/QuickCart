import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getOrderTrackingService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface OrderTrackingRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-060 GET /api/orders/:id/tracking
 * Returns authorized live tracking snapshot (customer owner, active assigned courier, or active admin scope).
 */
export async function GET(request: NextRequest, context: OrderTrackingRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer', 'delivery', 'admin'],
    });
    const { id } = await context.params;
    const tracking = await getOrderTrackingService(session.userId, session.role, id);
    return buildIdentityJsonResponse(tracking, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
