import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  VerifyPhoneInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { verifyPhoneCode } from '@quickcart/domain';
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
 * API-010: Verify 6-digit phone OTP and set phoneVerifiedAt (activating pending staff if prerequisites met).
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowPendingActivation: true,
    });
    const input = await parseJsonBody(request, VerifyPhoneInputSchema);
    const result = await verifyPhoneCode(session.userId, input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
