import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  ResetPasswordInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { resetPasswordByToken } from '@quickcart/domain';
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
 * API-005: Consume password reset token, update bcrypt hash, and revoke sessions.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const runtimeEnv = getWebRuntimeEnv();
    assertSameOriginRequest(request, runtimeEnv.APP_ORIGIN);
    const input = await parseJsonBody(request, ResetPasswordInputSchema);
    const { ctx } = await ensureIdentityDbAndContext(correlationId, extractClientIp(request));
    const result = await resetPasswordByToken(input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
