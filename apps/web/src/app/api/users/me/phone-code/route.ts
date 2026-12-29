import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { sendPhoneVerificationCode } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-009: Issue phone verification 6-digit OTP via encrypted AccountMessage job.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowPendingActivation: true,
    });
    const result = await sendPhoneVerificationCode(session.userId, ctx);
    return buildIdentityJsonResponse(result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
