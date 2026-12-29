import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  RegisterInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { registerCustomer } from '@quickcart/domain';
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
 * API-001: Public customer self-registration (always assigns customer + PendingActivation).
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const runtimeEnv = getWebRuntimeEnv();
    assertSameOriginRequest(request, runtimeEnv.APP_ORIGIN);
    const input = await parseJsonBody(request, RegisterInputSchema);
    const { ctx } = await ensureIdentityDbAndContext(correlationId, extractClientIp(request));
    const result = await registerCustomer(input, ctx);
    return buildIdentityJsonResponse(result, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
