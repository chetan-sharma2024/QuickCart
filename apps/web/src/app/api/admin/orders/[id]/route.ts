import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getAdminOrderDetailService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AdminOrderDetailRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-042 GET /api/admin/orders/:id
 * Authoritative admin order operational detail bundle (order, assignments, payments, refunds, allowedActions).
 */
export async function GET(request: NextRequest, context: AdminOrderDetailRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const bundle = await getAdminOrderDetailService(session.userId, id);
    return buildIdentityJsonResponse(bundle, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
