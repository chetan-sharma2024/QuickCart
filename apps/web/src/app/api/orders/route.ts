import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  OrderSubmitInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { createCheckoutOrder, listCustomerOrdersService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildCreateCheckoutOrderContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-035 GET /api/orders
 * Customer-scoped paginated order list with orderStatus, paymentStatus, and calendar range filters.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const queryObj = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await listCustomerOrdersService(session.userId, queryObj);
    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-034 POST /api/orders
 * Atomic, idempotent order creation (COD or Stripe Hosted Checkout) and stock reservation.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer'],
    });
    const input = await parseJsonBody(request, OrderSubmitInputSchema);
    const outcome = await createCheckoutOrder(
      session.userId,
      input,
      buildCreateCheckoutOrderContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/orders');
      revalidatePath(`/orders/${outcome.result.order.id}`);
      revalidatePath(`/orders/${outcome.result.order.id}/payment`);
      revalidatePath('/admin/payments');
      revalidatePath('/products');
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/products');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, outcome.replayed ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
