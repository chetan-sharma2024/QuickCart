import { revalidatePath } from 'next/cache';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  UpdateStoreSettingsInputSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { getAdminStoreSettings, updateAdminStoreSettings } from '@quickcart/domain';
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
 * API-079: Active admin read of full singleton StoreSettingsView.
 */
export async function GET(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const settings = await getAdminStoreSettings();
    return buildIdentityJsonResponse(settings, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}

/**
 * API-080: Active admin versioned PATCH of singleton StoreSettings with redacted AuditLog.
 */
export async function PATCH(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);
    const { session } = await requireVerifiedApiSession(request, {
      allowedRoles: ['admin'],
    });
    const input = await parseJsonBody(request, UpdateStoreSettingsInputSchema);
    const updated = await updateAdminStoreSettings(session.userId, input, {
      config: {
        ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
        ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
      },
      correlationId,
      now: new Date(),
    });

    revalidatePath('/');
    revalidatePath('/checkout');
    revalidatePath('/admin/settings');

    return buildIdentityJsonResponse(updated, correlationId, 200);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
