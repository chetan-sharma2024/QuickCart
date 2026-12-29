import type { NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { getChatHistoryService } from '@quickcart/domain';
import {
  buildChatPolicyOptions,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  searchParamsToRecord,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AssignmentChatRouteContext {
  params: Promise<{ assignmentId: string }>;
}

/**
 * API-063 GET /api/chat/:assignmentId
 * Paginates chronological plain-text messages within retention and returns read cursors & unread count.
 * Customer owner or currently assigned active courier only; admins are strictly denied.
 */
export async function GET(request: NextRequest, context: AssignmentChatRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer', 'delivery'],
    });
    const { assignmentId } = await context.params;
    const rawQuery = searchParamsToRecord(request.nextUrl.searchParams);

    const history = await getChatHistoryService({
      actor: {
        userId: session.userId,
        role: session.role,
        status: session.status,
        name: session.name,
      },
      assignmentId,
      rawQuery,
      ...buildChatPolicyOptions(env, correlationId),
    });

    return buildIdentityJsonResponse(history, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
