import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CreateCouponInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { createAdminCoupon, listAdminCoupons } from '@quickcart/domain';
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
 * API-087: GET/POST /api/admin/coupons — admin coupon listing and creation.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const coupons = await listAdminCoupons(session.userId);
    return buildIdentityJsonResponse(coupons, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, CreateCouponInputSchema);
    const created = await createAdminCoupon(session.userId, input);
    return buildIdentityJsonResponse(created, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
