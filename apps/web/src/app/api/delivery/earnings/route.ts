import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getCourierEarningsReportService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-069 GET /api/delivery/earnings
 * Returns courier-scoped immutable completed assignment earnings, daily series, and paginated history.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const queryObj = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await getCourierEarningsReportService(session.userId, queryObj);
    return buildIdentityJsonResponse(result.report, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
