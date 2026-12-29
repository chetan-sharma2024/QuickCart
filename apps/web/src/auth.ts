import 'server-only';
import NextAuth, { CredentialsSignin, type NextAuthConfig, type NextAuthResult } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Google from 'next-auth/providers/google';
import type { UserRole, UserStatus } from '@quickcart/contracts';
import { EmailSchema, resolveCorrelationId } from '@quickcart/contracts';
import {
  IdentityDomainError,
  resolveGoogleSignInOrLink,
  revokeSessionOnSignOut,
  verifyCredentialsAndCreateSession,
} from '@quickcart/domain';
import { consumeGoogleLinkIntentCookie } from './lib/server/google-link';
import {
  ensureIdentityDbAndContext,
  getWebRuntimeEnv,
  resolveAuthSecret,
} from './lib/server/identity-context';

class AccountSuspendedSigninError extends CredentialsSignin {
  public override code = 'ACCOUNT_SUSPENDED';
}

class RateLimitedSigninError extends CredentialsSignin {
  public override code = 'RATE_LIMITED';
}

declare module 'next-auth' {
  interface User {
    sid?: string;
    sessionVersion?: number;
    role?: UserRole;
    status?: UserStatus;
  }

  interface Session {
    user: {
      id: string;
      email: string;
      name: string;
      role: UserRole;
      status: UserStatus;
      sid: string;
      sessionVersion: number;
    };
  }
}

function buildAuthConfig(): NextAuthConfig {
  const env = getWebRuntimeEnv();
  const secret = resolveAuthSecret(env);

  const providers: NextAuthConfig['providers'] = [
    Credentials({
      name: 'Email and password',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        const rawEmail = typeof credentials?.email === 'string' ? credentials.email : '';
        const rawPassword = typeof credentials?.password === 'string' ? credentials.password : '';
        const parsedEmail = EmailSchema.safeParse(rawEmail);
        if (!parsedEmail.success || rawPassword.length < 1 || rawPassword.length > 128) {
          return null;
        }

        try {
          const { ctx } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
          const verified = await verifyCredentialsAndCreateSession(
            {
              email: parsedEmail.data,
              password: rawPassword,
            },
            ctx,
          );
          if (!verified) {
            return null;
          }
          return {
            id: verified.userId,
            email: verified.email,
            name: verified.name,
            role: verified.role,
            status: verified.status,
            sid: verified.sessionId,
            sessionVersion: verified.sessionVersion,
          };
        } catch (error: unknown) {
          if (error instanceof IdentityDomainError) {
            if (error.code === 'ACCOUNT_SUSPENDED') {
              throw new AccountSuspendedSigninError();
            }
            if (error.code === 'RATE_LIMITED') {
              throw new RateLimitedSigninError();
            }
          }
          return null;
        }
      },
    }),
  ];

  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.push(
      Google({
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      }),
    );
  }

  return {
    secret,
    trustHost: true,
    session: {
      strategy: 'jwt',
      maxAge: env.AUTH_SESSION_MAX_AGE_SECONDS,
    },
    pages: {
      signIn: '/login',
      error: '/login',
    },
    providers,
    callbacks: {
      async signIn({ user, account, profile }) {
        if (account?.provider !== 'google') {
          return true;
        }

        const providerSubject = account.providerAccountId;
        const rawEmail = typeof profile?.email === 'string' ? profile.email : user.email;
        const emailVerified = Boolean(
          (profile as { email_verified?: unknown } | undefined)?.email_verified === true,
        );

        if (!providerSubject || !rawEmail) {
          return '/login?error=OAuthProfileIncomplete';
        }

        try {
          const { ctx } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
          const explicitLinkIntent = await consumeGoogleLinkIntentCookie();

          const outcome = await resolveGoogleSignInOrLink(
            {
              providerSubject,
              email: rawEmail,
              emailVerified,
              ...(typeof user.name === 'string' ? { name: user.name } : {}),
              ...(typeof user.image === 'string' ? { avatarUrl: user.image } : {}),
              ...(explicitLinkIntent ? { explicitLinkUserId: explicitLinkIntent.userId } : {}),
            },
            ctx,
          );

          user.id = outcome.session.userId;
          user.email = outcome.session.email;
          user.name = outcome.session.name;
          user.role = outcome.session.role;
          user.status = outcome.session.status;
          user.sid = outcome.session.sessionId;
          user.sessionVersion = outcome.session.sessionVersion;

          if (explicitLinkIntent) {
            return '/account?googleLinked=1';
          }
          return true;
        } catch (error: unknown) {
          if (error instanceof IdentityDomainError) {
            if (error.code === 'OAUTH_LINK_REQUIRED') {
              return '/login?error=OAuthLinkRequired';
            }
            if (error.code === 'ACCOUNT_SUSPENDED') {
              return '/login?error=AccountSuspended';
            }
            if (error.code === 'ACCOUNT_CONFLICT') {
              return '/account?error=GoogleAccountConflict';
            }
          }
          return '/login?error=OAuthSigninFailed';
        }
      },

      jwt({ token, user }) {
        if (user) {
          token['sub'] = user.id;
          token['email'] = user.email;
          token['name'] = user.name;
          if (user.role) {
            token['role'] = user.role;
          }
          if (user.status) {
            token['status'] = user.status;
          }
          if (user.sid) {
            token['sid'] = user.sid;
          }
          if (typeof user.sessionVersion === 'number') {
            token['sessionVersion'] = user.sessionVersion;
          }
        }
        return token;
      },

      session({ session, token }) {
        const userId = typeof token['sub'] === 'string' ? token['sub'] : '';
        const sid = typeof token['sid'] === 'string' ? token['sid'] : '';
        const sessionVersion =
          typeof token['sessionVersion'] === 'number' ? token['sessionVersion'] : 0;
        const role = (token['role'] as UserRole | undefined) ?? 'customer';
        const status = (token['status'] as UserStatus | undefined) ?? 'PendingActivation';

        session.user = {
          id: userId,
          email: typeof token['email'] === 'string' ? token['email'] : '',
          emailVerified: null,
          name: typeof token['name'] === 'string' ? token['name'] : '',
          role,
          status,
          sid,
          sessionVersion,
        };
        return session;
      },
    },
    events: {
      async signOut(message) {
        if ('token' in message && message.token && typeof message.token['sid'] === 'string') {
          try {
            await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
            await revokeSessionOnSignOut(message.token['sid']);
          } catch {
            // Sign-out clears client cookie even if DB connection is momentarily unreachable.
          }
        }
      },
    },
  };
}

const nextAuth: NextAuthResult = NextAuth(buildAuthConfig);

export const handlers: NextAuthResult['handlers'] = nextAuth.handlers;
export const auth: NextAuthResult['auth'] = nextAuth.auth;
export const signIn: NextAuthResult['signIn'] = nextAuth.signIn;
export const signOut: NextAuthResult['signOut'] = nextAuth.signOut;
export const authHandlers: NextAuthResult['handlers'] = nextAuth.handlers;
