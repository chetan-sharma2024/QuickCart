import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CheckoutInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { quoteCheckout } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildCheckoutQuoteContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-033 POST /api/checkout/quote
 * Strictly read-only authoritative server quote calculation for verified customer accounts.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const input = await parseJsonBody(request, CheckoutInputSchema);
    const quote = await quoteCheckout(session.userId, input, buildCheckoutQuoteContext(env));
    return buildIdentityJsonResponse(quote, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
