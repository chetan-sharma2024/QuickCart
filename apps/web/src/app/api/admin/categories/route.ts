import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CreateCategoryInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { createAdminCategory, listAdminCategoriesForAdmin } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildCatalogServiceContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-023: Admin list of active and archived categories.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const query = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await listAdminCategoriesForAdmin(session.userId, query);
    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-024: Active admin category creation with audit & outbox.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, CreateCategoryInputSchema);
    const created = await createAdminCategory(
      session.userId,
      input,
      buildCatalogServiceContext(correlationId),
    );

    revalidatePath('/');
    revalidatePath('/products');
    revalidatePath('/admin/categories');
    revalidatePath('/admin/products');

    return buildIdentityJsonResponse(created, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
