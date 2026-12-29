import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getCustomerOrderDetailService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface OrderDetailRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-036 GET /api/orders/:id
 * Owner-only immutable order snapshot, reservation deadline, payment summary, and timeline.
 */
export async function GET(request: NextRequest, context: OrderDetailRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const { id } = await context.params;
    const order = await getCustomerOrderDetailService(session.userId, id);
    return buildIdentityJsonResponse(order, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
