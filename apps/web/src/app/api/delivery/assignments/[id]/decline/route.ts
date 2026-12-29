import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { DispatchDomainError, declineCourierAssignmentService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface CourierDeclineRouteContext {
  params: Promise<{ id: string }>;
}

/**
 * API-055 POST /api/delivery/assignments/:id/decline
 * Records an idempotent personal offer decline for the current courier without closing the broadcast.
 */
export async function POST(request: NextRequest, context: CourierDeclineRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const { id } = await context.params;

    const rawBody = (await request.text()).trim();
    if (rawBody.length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw new DispatchDomainError({
          httpStatus: 400,
          code: 'VALIDATION_ERROR',
          message: 'Decline endpoint does not accept malformed JSON request bodies.',
        });
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        Object.keys(parsed).length > 0
      ) {
        throw new DispatchDomainError({
          httpStatus: 400,
          code: 'VALIDATION_ERROR',
          message: 'Decline endpoint does not accept extra body fields.',
        });
      }
    }

    const result = await declineCourierAssignmentService(session.userId, id, {
      now: new Date(),
    });

    revalidatePath('/delivery');
    revalidatePath('/delivery/assignments');

    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
