import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  StaffInviteInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { inviteStaff } from '@quickcart/domain';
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
 * API-015: Idempotent admin staff invitation for admin or delivery roles.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, StaffInviteInputSchema);
    const idempotencyKey = request.headers.get('idempotency-key') ?? '';
    const result = await inviteStaff(session.userId, input, idempotencyKey, ctx);
    return buildIdentityJsonResponse(result.data, correlationId, result.replayed ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
