import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CreateProductInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { createAdminProduct, listAdminProducts } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildProductCommandContext,
  extractIdempotencyKeyHeader,
  getWebRuntimeEnv,
  parseJsonBody,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-026: Admin list of all products (active, archived, paused, low-stock).
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const query = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await listAdminProducts(session.userId, query);
    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-028: Idempotent grocery item creation with opening stock `Receipt` movement.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, CreateProductInputSchema);
    const outcome = await createAdminProduct(
      session.userId,
      input,
      buildProductCommandContext(env, correlationId, extractIdempotencyKeyHeader(request)),
    );

    if (!outcome.replayed) {
      revalidatePath('/');
      revalidatePath('/products');
      revalidatePath('/admin/products');
      revalidatePath('/admin/inventory');
      revalidatePath('/admin/inventory/history');
    }

    return buildIdentityJsonResponse(outcome.product, correlationId, outcome.replayed ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
