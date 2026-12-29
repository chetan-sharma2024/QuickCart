import type { NextRequest } from 'next/server';
import {
  AdminRefundRequestsQuerySchema,
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { RefundRequestDomainError, listAdminRefundRequests } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  ensureIdentityDbAndContext,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-093: GET /api/admin/refund-requests — admin manual refund requests queue.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    await ensureIdentityDbAndContext(correlationId);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });

    const sp = request.nextUrl.searchParams;
    const raw: Record<string, string> = {};
    for (const key of ['status', 'orderId', 'search', 'limit']) {
      const val = sp.get(key);
      if (val && val.trim().length > 0) {
        raw[key] = val.trim();
      }
    }

    const parsed = AdminRefundRequestsQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new RefundRequestDomainError({
        httpStatus: 400,
        code: 'VALIDATION_ERROR',
        message: 'Invalid refund request filter parameters.',
      });
    }

    const result = await listAdminRefundRequests(session.userId, parsed.data);
    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
