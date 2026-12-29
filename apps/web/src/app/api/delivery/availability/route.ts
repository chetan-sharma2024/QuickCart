import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CourierAvailabilityPatchInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { updateCourierAvailabilityService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  parseJsonBody,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-051 PATCH /api/delivery/availability
 * Toggles courier availability preference with optimistic concurrency and active-trip guard.
 */
export async function PATCH(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['delivery'],
    });
    const input = await parseJsonBody(request, CourierAvailabilityPatchInputSchema);
    const result = await updateCourierAvailabilityService(session.userId, input, {
      now: new Date(),
      heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    });

    revalidatePath('/delivery');
    revalidatePath('/delivery/assignments');
    revalidatePath('/delivery/profile');

    return buildIdentityJsonResponse(result, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
