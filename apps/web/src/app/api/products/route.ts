import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { listPublicProducts } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  ensureIdentityDbAndContext,
  searchParamsToRecord,
} from '@/lib/server/identity-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-020: Public storefront catalog search, category filter, sort, and cursor pagination.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    await ensureIdentityDbAndContext(correlationId);
    const query = searchParamsToRecord(request.nextUrl.searchParams);
    const result = await listPublicProducts(query);
    return buildIdentityJsonResponse(result.items, correlationId, 200, {
      meta: result.meta,
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
