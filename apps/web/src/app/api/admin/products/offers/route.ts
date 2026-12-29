import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  BulkProductOfferInputSchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { bulkUpdateAdminProductOffers } from '@quickcart/domain';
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
 * API-091: PATCH /api/admin/products/offers — bulk or single targeted product offer toggle.
 */
export async function PATCH(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, BulkProductOfferInputSchema);
    const result = await bulkUpdateAdminProductOffers(session.userId, input);
    revalidatePath('/');
    revalidatePath('/products');
    revalidatePath('/admin/products');
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
