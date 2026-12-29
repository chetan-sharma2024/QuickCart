import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  ResendVerificationInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { resendEmailVerification } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  ensureIdentityDbAndContext,
  extractClientIp,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-003: Non-enumerating cooldown-gated email verification resend.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const runtimeEnv = getWebRuntimeEnv();
    assertSameOriginRequest(request, runtimeEnv.APP_ORIGIN);
    const input = await parseJsonBody(request, ResendVerificationInputSchema);
    const { ctx } = await ensureIdentityDbAndContext(correlationId, extractClientIp(request));
    const result = await resendEmailVerification(input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 202);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
