import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  CreateGlobalCampaignInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { createAdminGlobalCampaign, listAdminGlobalCampaigns } from '@quickcart/domain';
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
 * API-089: GET/POST /api/admin/campaigns — admin global promotional campaigns.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const campaigns = await listAdminGlobalCampaigns(session.userId, new Date());
    return buildIdentityJsonResponse(campaigns, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, CreateGlobalCampaignInputSchema);
    const created = await createAdminGlobalCampaign(session.userId, input, new Date());
    revalidatePath('/');
    revalidatePath('/products');
    return buildIdentityJsonResponse(created, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
