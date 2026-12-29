import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateCategoryInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { updateAdminCategory } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildCatalogServiceContext,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-025: Versioned category edit, sort order update, or deactivation.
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
    const input = await parseJsonBody(request, UpdateCategoryInputSchema);
    const updated = await updateAdminCategory(
      session.userId,
      id,
      input,
      buildCatalogServiceContext(correlationId),
    );

    revalidatePath('/');
    revalidatePath('/products');
    revalidatePath('/admin/categories');
    revalidatePath('/admin/products');

    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
