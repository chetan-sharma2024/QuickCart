import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  VerifyDeliveryOtpInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { verifyDeliveryOtpAndCompleteService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildDispatchCommandContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface VerifyOtpRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-059 POST /api/delivery/assignments/:id/verify-otp
 * Verifies the customer-supplied 6-digit OTP, enforces COD exact collection if applicable,
 * completes the order & assignment, settles COD payment, and releases the courier lock atomically.
 */
export async function POST(request: NextRequest, context: VerifyOtpRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, VerifyDeliveryOtpInputSchema);
    const outcome = await verifyDeliveryOtpAndCompleteService(
      session.userId,
      id,
      input,
      buildDispatchCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/delivery');
      revalidatePath('/delivery/active');
      revalidatePath('/delivery/active/complete');
      revalidatePath('/admin/dispatch');
      revalidatePath('/admin/orders');
      revalidatePath(`/admin/orders/${outcome.result.order.id}`);
      revalidatePath('/admin/payments');
      revalidatePath('/orders');
      revalidatePath(`/orders/${outcome.result.order.id}`);
      revalidatePath(`/orders/${outcome.result.order.id}/tracking`);
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
