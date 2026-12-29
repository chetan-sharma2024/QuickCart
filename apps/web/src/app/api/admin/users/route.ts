import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
  type AdminUsersListQuery,
} from '@quickcart/contracts';
import { listAdminUsers } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-013: Admin cursor-paginated user roster with filter support.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });

    const queryObject: Record<string, string> = {};
    for (const [key, value] of request.nextUrl.searchParams.entries()) {
      queryObject[key] = value;
    }

    const result = await listAdminUsers(
      session.userId,
      queryObject as unknown as AdminUsersListQuery,
      ctx,
    );

    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
