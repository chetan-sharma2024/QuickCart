import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { markUserNotificationReadService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-068 PATCH /api/notifications/[id]/read
 * Idempotently marks a recipient-owned notification as read and preserves its initial readAt timestamp.
 */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer', 'delivery', 'admin'],
    });
    const { id } = await context.params;
    const notice = await markUserNotificationReadService(session.userId, id);
    revalidatePath('/notifications');
    return buildIdentityJsonResponse(notice, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
