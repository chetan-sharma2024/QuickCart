import { type NextRequest } from 'next/server';
import { z } from 'zod';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { IdentityDomainError, issueSocketTokenService } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  getWebRuntimeEnv,
  resolveSocketSigningKey,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EmptySocketTokenBodySchema = z.strictObject({});

/**
 * API-012 POST /api/auth/socket-token
 * Issues a short-lived signed JWT scoped to `quickcart-realtime` for active,
 * non-suspended users with an unrevoked `UserSession` and matching `sessionVersion`.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));

  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);

    const rawBody = await request.text();
    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        throw new IdentityDomainError({
          httpStatus: 400,
          code: 'VALIDATION_ERROR',
          message: 'Request body must be empty or valid empty JSON.',
        });
      }
      EmptySocketTokenBodySchema.parse(parsedJson);
    }

    const verified = await requireVerifiedApiSession(request, {
      allowPendingActivation: false,
    });

    const tokenDto = await issueSocketTokenService({
      session: verified.session,
      signingKey: resolveSocketSigningKey(env),
      ttlSeconds: env.SOCKET_TOKEN_TTL_SECONDS,
    });

    return buildIdentityJsonResponse(tokenDto, verified.correlationId, 200, {
      extraHeaders: {
        'Cache-Control': 'no-store',
      },
    });
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
