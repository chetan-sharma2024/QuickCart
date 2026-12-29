import 'server-only';
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { getWebRuntimeEnv, resolveAuthSecret } from './identity-context';

export const GOOGLE_LINK_COOKIE_NAME = 'qc_google_link_intent';
const LINK_INTENT_TTL_SECONDS = 300;

interface GoogleLinkIntentPayload {
  userId: string;
  sessionId: string;
  exp: number;
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac('sha256', `google-link:${secret}`)
    .update(encodedPayload)
    .digest('base64url');
}

export async function issueGoogleLinkIntentCookie(input: {
  userId: string;
  sessionId: string;
}): Promise<void> {
  const env = getWebRuntimeEnv();
  const secret = resolveAuthSecret(env);
  const payload: GoogleLinkIntentPayload = {
    userId: input.userId,
    sessionId: input.sessionId,
    exp: Math.floor(Date.now() / 1000) + LINK_INTENT_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signPayload(encoded, secret);

  const cookieStore = await cookies();
  cookieStore.set(GOOGLE_LINK_COOKIE_NAME, `${encoded}.${signature}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: LINK_INTENT_TTL_SECONDS,
  });
}

export async function consumeGoogleLinkIntentCookie(): Promise<{
  userId: string;
  sessionId: string;
} | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(GOOGLE_LINK_COOKIE_NAME)?.value;
  if (!raw) {
    return null;
  }

  cookieStore.delete(GOOGLE_LINK_COOKIE_NAME);

  const dotIndex = raw.indexOf('.');
  if (dotIndex <= 0) {
    return null;
  }
  const encoded = raw.slice(0, dotIndex);
  const providedSig = raw.slice(dotIndex + 1);

  const env = getWebRuntimeEnv();
  const secret = resolveAuthSecret(env);
  const expectedSig = signPayload(encoded, secret);

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<GoogleLinkIntentPayload>;
    if (
      typeof parsed.userId !== 'string' ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return { userId: parsed.userId, sessionId: parsed.sessionId };
  } catch {
    return null;
  }
}
