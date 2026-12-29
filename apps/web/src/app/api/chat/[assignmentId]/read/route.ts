import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  MarkChatReadInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { markChatReadService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildChatPolicyOptions,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AssignmentChatReadRouteContext {
  params: Promise<{ assignmentId: string }>;
}

/**
 * API-064 PATCH /api/chat/:assignmentId/read
 * Advances caller's monotonic ChatReadState cursor and emits private chat-read-updated event.
 */
export async function PATCH(request: NextRequest, context: AssignmentChatReadRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer', 'delivery'],
    });
    const { assignmentId } = await context.params;
    const body = await parseJsonBody(request, MarkChatReadInputSchema);

    const outcome = await markChatReadService({
      actor: {
        userId: session.userId,
        role: session.role,
        status: session.status,
        name: session.name,
      },
      assignmentId,
      rawBody: body,
      emitOutbox: true,
      ...buildChatPolicyOptions(env, correlationId),
    });

    return buildIdentityJsonResponse(outcome.result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
