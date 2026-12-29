import { NextResponse, type NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER } from '@quickcart/contracts';
import { buildWebReadyHealthResponse } from '@/lib/server/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-082: Dependency-aware readiness probe.
 * Performs a fresh, uncached env + read-only DB ping check on every request.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const result = await buildWebReadyHealthResponse(request.headers.get(CORRELATION_ID_HEADER));

  return NextResponse.json(result.body, {
    status: result.status,
    headers: {
      [CORRELATION_ID_HEADER]: result.correlationId,
      'Cache-Control': 'no-store',
    },
  });
}
