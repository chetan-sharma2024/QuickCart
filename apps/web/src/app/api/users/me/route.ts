import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateMeInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { getOwnProfile, updateOwnProfile } from '@quickcart/domain';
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
 * API-007: Fetch authenticated user's own profile (UserSelf DTO).
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowPendingActivation: true,
    });
    const profile = await getOwnProfile(session.userId);
    return buildIdentityJsonResponse(profile, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-008: Optimistically-versioned profile edit for authenticated user.
 */
export async function PATCH(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    assertSameOriginRequest(request, getWebRuntimeEnv().APP_ORIGIN);
    const { session, ctx } = await requireVerifiedApiSession(request, {
      allowPendingActivation: true,
    });
    const input = await parseJsonBody(request, UpdateMeInputSchema);
    const updated = await updateOwnProfile(session.userId, input, ctx);
    revalidatePath('/account');
    revalidatePath('/delivery/profile');
    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
