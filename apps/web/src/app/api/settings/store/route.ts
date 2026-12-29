import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getPublicStoreSettings } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  ensureIdentityDbAndContext,
} from '@/lib/server/identity-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-022: Public store settings with server-derived `isAcceptingOrders`.
 * Returns 503 STORE_UNCONFIGURED when store settings or location are unconfigured.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    await ensureIdentityDbAndContext(correlationId);
    const settings = await getPublicStoreSettings({ now: new Date() });
    return buildIdentityJsonResponse(settings, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
