import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getAdminDashboardReportService } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-077 GET /api/admin/dashboard
 * Admin KPIs, reconciled financial ledger metrics, operational snapshot, and chronological daily series.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const env = getWebRuntimeEnv();
    const queryObj = searchParamsToRecord(request.nextUrl.searchParams);
    const report = await getAdminDashboardReportService(session.userId, queryObj, {
      heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    });
    return buildIdentityJsonResponse(report, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
