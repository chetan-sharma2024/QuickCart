import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateUserStatusInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { updateAdminUserStatus } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-017: Admin suspend or reactivate user account with last-admin guard and audit log.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { id } = await context.params;
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, UpdateUserStatusInputSchema);
    const updated = await updateAdminUserStatus(session.userId, id, input, ctx);
    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
