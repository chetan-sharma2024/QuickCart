'use server';

import { resolveCorrelationId } from '@quickcart/contracts';
import { validateActiveSessionFromDb } from '@quickcart/domain';
import { auth, signIn, signOut } from '@/auth';
import { issueGoogleLinkIntentCookie } from './google-link';
import { ensureIdentityDbAndContext, sanitizeSameOriginReturnTo } from './identity-context';
import { isGoogleOAuthConfigured } from './session';

export async function startGoogleSignInAction(rawReturnTo?: string): Promise<void> {
  if (!isGoogleOAuthConfigured()) {
    return;
  }
  const redirectTo = sanitizeSameOriginReturnTo(rawReturnTo, '/');
  await signIn('google', { redirectTo });
}

export async function startGoogleAccountLinkAction(): Promise<{ error?: string }> {
  if (!isGoogleOAuthConfigured()) {
    return { error: 'Google OAuth is not configured for this environment.' };
  }

  const authSession = await auth();
  if (!authSession?.user?.id || !authSession.user.sid) {
    return { error: 'Sign in required before linking a Google account.' };
  }

  await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
  const verified = await validateActiveSessionFromDb(
    {
      userId: authSession.user.id,
      sessionId: authSession.user.sid,
      sessionVersion: authSession.user.sessionVersion,
    },
    { allowPendingActivation: true },
  );

  await issueGoogleLinkIntentCookie({
    userId: verified.userId,
    sessionId: verified.sessionId,
  });

  await signIn('google', { redirectTo: '/account?googleLinked=1' });
  return {};
}

export async function signOutServerAction(): Promise<void> {
  await signOut({ redirectTo: '/login' });
}
