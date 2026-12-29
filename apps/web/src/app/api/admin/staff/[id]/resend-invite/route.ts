import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  ResendStaffInviteInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { resendStaffInvite } from '@quickcart/domain';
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
 * API-016: Admin resend staff invitation for PendingActivation staff.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { id } = await context.params;
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, ResendStaffInviteInputSchema);
    const result = await resendStaffInvite(session.userId, id, input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
