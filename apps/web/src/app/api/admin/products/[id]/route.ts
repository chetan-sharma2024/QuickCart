import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateProductInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { getAdminProductById, updateAdminProduct } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildProductCommandContext,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-027: Admin single product lookup (includes archived and unsellable items).
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const product = await getAdminProductById(session.userId, id);
    return buildIdentityJsonResponse(product, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-029: Optimistically-versioned product metadata/price/archive/image update.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const { id } = await context.params;
    const input = await parseJsonBody(request, UpdateProductInputSchema);
    const updated = await updateAdminProduct(
      session.userId,
      id,
      input,
      buildProductCommandContext(env, correlationId),
    );

    revalidatePath('/');
    revalidatePath('/products');
    revalidatePath(`/products/${updated.id}`);
    revalidatePath('/admin/products');
    revalidatePath(`/admin/products/${updated.id}/edit`);
    revalidatePath('/admin/inventory');

    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
