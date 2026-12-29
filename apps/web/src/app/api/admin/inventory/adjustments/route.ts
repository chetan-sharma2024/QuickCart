import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  InventoryAdjustmentInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { adjustAdminInventory } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildInventoryCommandContext,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-031: Idempotent, version-guarded manual stock adjustment (`onHand` delta only).
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, InventoryAdjustmentInputSchema);
    const outcome = await adjustAdminInventory(
      session.userId,
      input,
      buildInventoryCommandContext(correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/');
      revalidatePath('/products');
      revalidatePath(`/products/${outcome.result.product.id}`);
      revalidatePath('/admin/products');
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/inventory/adjustments');
      revalidatePath('/admin/inventory/history');
    }

    return buildIdentityJsonResponse(outcome.result, correlationId, outcome.replayed ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
