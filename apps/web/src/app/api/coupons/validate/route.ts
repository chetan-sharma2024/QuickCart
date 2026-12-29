import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  ValidateCouponInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { validateCouponForCart } from '@quickcart/domain';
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
 * API-086: POST /api/coupons/validate — server-side coupon eligibility and stacked discount preview.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request);
    const input = await parseJsonBody(request, ValidateCouponInputSchema);
    const result = await validateCouponForCart(session.userId, input, new Date());
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
