import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  VerifyEmailInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { verifyEmailByToken } from '@quickcart/domain';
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
 * API-002: Single-use email verification token consumption.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const runtimeEnv = getWebRuntimeEnv();
    assertSameOriginRequest(request, runtimeEnv.APP_ORIGIN);
    const input = await parseJsonBody(request, VerifyEmailInputSchema);
    const { ctx } = await ensureIdentityDbAndContext(correlationId, extractClientIp(request));
    const result = await verifyEmailByToken(input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
