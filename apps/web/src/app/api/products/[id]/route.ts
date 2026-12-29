import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getPublicProductById } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  ensureIdentityDbAndContext,
} from '@/lib/server/identity-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-021: Public single active and sellable grocery product lookup.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    await ensureIdentityDbAndContext(correlationId);
    const { id } = await context.params;
    const product = await getPublicProductById(id);
    return buildIdentityJsonResponse(product, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
