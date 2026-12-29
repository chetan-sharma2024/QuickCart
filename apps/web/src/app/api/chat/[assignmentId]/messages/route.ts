import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  SendChatMessageInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { sendChatMessageService } from '@quickcart/domain';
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

interface AssignmentChatMessagesRouteContext {
  params: Promise<{ assignmentId: string }>;
}

/**
 * API-065 POST /api/chat/:assignmentId/messages
 * REST fallback & idempotent durable sender sharing the same domain service as Socket send-chat-message.
 */
export async function POST(request: NextRequest, context: AssignmentChatMessagesRouteContext) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['customer', 'delivery'],
    });
    const { assignmentId } = await context.params;
    const body = await parseJsonBody(request, SendChatMessageInputSchema);

    const outcome = await sendChatMessageService({
      actor: {
        userId: session.userId,
        role: session.role,
        status: session.status,
        name: session.name,
      },
      assignmentId,
      rawBody: body,
      emitViaOutbox: true,
      ...buildChatPolicyOptions(env, correlationId),
    });

    return buildIdentityJsonResponse(outcome.message, correlationId, outcome.isReplay ? 200 : 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
