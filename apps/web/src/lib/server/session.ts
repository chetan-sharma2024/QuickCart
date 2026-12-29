import 'server-only';
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  resolveCorrelationId,
  type CorrelationId,
  type UserRole,
} from '@quickcart/contracts';
import {
  IdentityDomainError,
  validateActiveSessionFromDb,
  type IdentityServiceContext,
  type VerifiedSessionUser,
} from '@quickcart/domain';
import { auth } from '@/auth';
import {
  ensureIdentityDbAndContext,
  extractClientIp,
  getWebRuntimeEnv,
  sanitizeSameOriginReturnTo,
} from './identity-context';

export interface VerifiedRequestSession {
  session: VerifiedSessionUser;
  ctx: IdentityServiceContext;
  correlationId: CorrelationId;
}

export async function requireVerifiedApiSession(
  request: NextRequest,
  options: {
    allowedRoles?: readonly UserRole[];
    allowPendingActivation?: boolean;
  } = {},
): Promise<VerifiedRequestSession> {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  const clientIp = extractClientIp(request);

  const authSession = await auth();

  if (!authSession?.user?.id || !authSession.user.sid) {
    throw new IdentityDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const { ctx } = await ensureIdentityDbAndContext(correlationId, clientIp);

  const verified = await validateActiveSessionFromDb(
    {
      userId: authSession.user.id,
      sessionId: authSession.user.sid,
      sessionVersion: authSession.user.sessionVersion,
    },
    {
      ...(options.allowedRoles ? { allowedRoles: options.allowedRoles } : {}),
      ...(options.allowPendingActivation !== undefined
        ? { allowPendingActivation: options.allowPendingActivation }
        : {}),
      now: new Date(),
    },
  );

  return {
    session: verified,
    ctx,
    correlationId,
  };
}

export async function getOptionalVerifiedPageSession(): Promise<VerifiedSessionUser | null> {
  try {
    const authSession = await auth();
    if (!authSession?.user?.id || !authSession.user.sid) {
      return null;
    }
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    return await validateActiveSessionFromDb(
      {
        userId: authSession.user.id,
        sessionId: authSession.user.sid,
        sessionVersion: authSession.user.sessionVersion,
      },
      {
        allowPendingActivation: true,
        now: new Date(),
      },
    );
  } catch {
    return null;
  }
}

export async function requireVerifiedPageSession(options: {
  returnTo: string;
  allowedRoles?: readonly UserRole[];
  allowPendingActivation?: boolean;
}): Promise<
  | { kind: 'ok'; session: VerifiedSessionUser }
  | { kind: 'forbidden'; role: UserRole; status: VerifiedSessionUser['status'] }
> {
  const safeReturnTo = sanitizeSameOriginReturnTo(options.returnTo, '/');
  const authSession = await auth();
  if (!authSession?.user?.id || !authSession.user.sid) {
    redirect(`/login?returnTo=${encodeURIComponent(safeReturnTo)}`);
  }

  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const verified = await validateActiveSessionFromDb(
      {
        userId: authSession.user.id,
        sessionId: authSession.user.sid,
        sessionVersion: authSession.user.sessionVersion,
      },
      {
        allowPendingActivation: options.allowPendingActivation ?? false,
        ...(options.allowedRoles ? { allowedRoles: options.allowedRoles } : {}),
        now: new Date(),
      },
    );
    return { kind: 'ok', session: verified };
  } catch (error: unknown) {
    if (error instanceof IdentityDomainError) {
      if (error.code === 'UNAUTHENTICATED' || error.code === 'SESSION_REVOKED') {
        redirect(`/login?returnTo=${encodeURIComponent(safeReturnTo)}&reason=session_expired`);
      }
      if (error.code === 'ACCOUNT_SUSPENDED') {
        redirect(`/login?error=AccountSuspended`);
      }
      if (error.code === 'ACCOUNT_NOT_ACTIVE' || error.code === 'FORBIDDEN') {
        return {
          kind: 'forbidden',
          role: authSession.user.role,
          status: authSession.user.status,
        };
      }
    }
    redirect(`/login?returnTo=${encodeURIComponent(safeReturnTo)}`);
  }
}

export function isGoogleOAuthConfigured(): boolean {
  const env = getWebRuntimeEnv();
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}
