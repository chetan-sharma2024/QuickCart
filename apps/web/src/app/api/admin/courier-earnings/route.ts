import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { listAdminCourierEarningsService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-078 GET /api/admin/courier-earnings
 * Admin paginated per-courier completed assignment earnings breakdown.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const queryObj = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await listAdminCourierEarningsService(session.userId, queryObj);
    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
