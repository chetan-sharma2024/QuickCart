import { NextResponse, type NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER } from '@quickcart/contracts';
import { buildWebLiveHealthResponse } from '@/lib/server/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-081: Process liveness probe.
 * Database-independent; never awaits DB initialization or pings MongoDB.
 */
export function GET(request: NextRequest): NextResponse {
  const result = buildWebLiveHealthResponse(request.headers.get(CORRELATION_ID_HEADER));

  return NextResponse.json(result.body, {
    status: result.status,
    headers: {
      [CORRELATION_ID_HEADER]: result.correlationId,
      'Cache-Control': 'no-store',
    },
  });
}
