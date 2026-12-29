import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateCouponInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import {
  deleteAdminCoupon,
  getAdminCouponById,
  updateAdminCoupon,
} from '@quickcart/domain';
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
 * API-088: GET/PATCH/DELETE /api/admin/coupons/[id] — admin coupon management.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const coupon = await getAdminCouponById(session.userId, id);
    return buildIdentityJsonResponse(coupon, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, UpdateCouponInputSchema);
    const updated = await updateAdminCoupon(session.userId, id, input);
    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    await deleteAdminCoupon(session.userId, id);
    return buildIdentityJsonResponse({ deleted: true }, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
