import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getAdminUserDetail } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-014: Admin user profile & history detail lookup.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { id } = await context.params;
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const detail = await getAdminUserDetail(session.userId, id, ctx);
    return buildIdentityJsonResponse(detail, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
