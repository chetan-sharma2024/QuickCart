'use client';

import { getSession, signIn } from 'next-auth/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, LogIn } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { EmailSchema, type UserRole, type UserSelf } from '@quickcart/contracts';
import {
  apiFetch,
  clearClientSensitiveState,
  getDefaultHomeForRole,
  sanitizeClientReturnTo,
} from '@/lib/client/api';
import { startGoogleSignInAction } from '@/lib/server/auth-actions';
import { FormErrorSummary } from './FormErrorSummary';
import { PasswordInput } from './PasswordInput';

interface LoginViewProps {
  googleEnabled: boolean;
  initialReturnTo: string;
  initialError?: string;
  initialReason?: string;
}

function mapUrlErrorToMessage(errorCode?: string, reason?: string): string | null {
  if (reason === 'session_expired') {
    return 'Your session has expired or was revoked. Please sign in again to continue.';
  }
  switch (errorCode) {
    case 'AccountSuspended':
      return 'This account has been suspended. Contact store administration if you need assistance.';
    case 'OAuthLinkRequired':
      return 'An account with this email already exists. Sign in with your password first, then link Google from your Account settings.';
    case 'OAuthProfileIncomplete':
    case 'OAuthSigninFailed':
      return 'Google sign-in could not be completed. Please try again or use email and password.';
    case 'AccessDenied':
      return 'Sign-in was cancelled or denied.';
    default:
      return null;
  }
}

export function LoginView({
  googleEnabled,
  initialReturnTo,
  initialError,
  initialReason,
}: LoginViewProps) {
  const router = useRouter();
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const safeReturnTo = sanitizeClientReturnTo(initialReturnTo, '/');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(() =>
    mapUrlErrorToMessage(initialError, initialReason),
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }

    const nextErrors: { email?: string; password?: string } = {};
    const parsedEmail = EmailSchema.safeParse(email);
    if (!parsedEmail.success) {
      nextErrors.email = 'Enter a valid email address.';
    }
    if (password.length === 0) {
      nextErrors.password = 'Enter your password.';
    }

    if (nextErrors.email || nextErrors.password) {
      setFieldErrors(nextErrors);
      setFormError('Fix the highlighted fields to sign in.');
      if (nextErrors.email) {
        emailInputRef.current?.focus();
      } else if (nextErrors.password) {
        passwordInputRef.current?.focus();
      }
      return;
    }

    setFieldErrors({});
    setFormError(null);
    setPending(true);

    try {
      clearClientSensitiveState();
      const result = await signIn('credentials', {
        email: parsedEmail.data,
        password,
        redirect: false,
      });

      if (!result || result.error) {
        if (result?.code === 'ACCOUNT_SUSPENDED') {
          setFormError(
            'This account has been suspended. Contact store administration for support.',
          );
        } else if (result?.code === 'RATE_LIMITED') {
          setFormError('Too many sign-in attempts. Please wait a few minutes and try again.');
        } else {
          setFormError('Email or password is incorrect.');
        }
        setPending(false);
        return;
      }

      let role: UserRole | undefined;
      try {
        const me = await apiFetch<UserSelf>('/api/users/me');
        role = me.data.role;
      } catch {
        const freshSession = await getSession();
        const sessionUser = freshSession?.user as { role?: UserRole } | undefined;
        role = sessionUser?.role;
      }

      let destination = safeReturnTo;
      if (safeReturnTo === '/') {
        destination = getDefaultHomeForRole(role);
      }

      router.push(destination);
      router.refresh();
    } catch {
      setFormError('Unable to sign in right now. Please try again.');
      setPending(false);
    }
  };

  return (
    <div className="mx-auto max-w-md py-4 sm:py-8">
      <section
        aria-labelledby="login-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Account access</p>
          <h1 id="login-heading" className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Sign in to QuickCart
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Continue shopping, track orders, or manage store and courier workflows.
          </p>
        </div>

        {initialReason === 'password_reset' ? (
          <div
            role="status"
            className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
          >
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
            <span>
              Your password was updated and prior sessions were signed out. Sign in below.
            </span>
          </div>
        ) : null}

        {formError ? (
          <div className="mt-5">
            <FormErrorSummary
              title="Sign-in could not be completed"
              message={formError}
              details={[
                ...(fieldErrors.email
                  ? [{ field: 'email', code: 'VALIDATION_ERROR', message: fieldErrors.email }]
                  : []),
                ...(fieldErrors.password
                  ? [{ field: 'password', code: 'VALIDATION_ERROR', message: fieldErrors.password }]
                  : []),
              ]}
              fieldIdMap={{ email: 'login-email', password: 'login-password' }}
            />
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="block text-sm font-medium text-[#142B26]">
              Email address <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={emailInputRef}
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={pending}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
              className={`min-h-[44px] w-full rounded-lg border bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] ${
                fieldErrors.email
                  ? 'border-[#B42318] focus:border-[#B42318]'
                  : 'border-[#D8E4DE] focus:border-[#075E46]'
              }`}
            />
            {fieldErrors.email ? (
              <p id="login-email-error" className="text-xs font-medium text-[#B42318]">
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <PasswordInput
            id="login-password"
            name="password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            placeholder="Enter your password"
            required
            disabled={pending}
            error={fieldErrors.password}
            inputRef={passwordInputRef}
          />

          <div className="flex items-center justify-end">
            <Link
              href="/forgot-password"
              className="text-sm font-medium text-[#075E46] hover:underline"
            >
              Forgot password?
            </Link>
          </div>

          <button
            type="submit"
            disabled={pending}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            <LogIn aria-hidden="true" className="h-4 w-4" />
            <span>{pending ? 'Signing in...' : 'Sign in'}</span>
          </button>
        </form>

        <div className="my-6 border-t border-[#D8E4DE]" />

        {googleEnabled ? (
          <form action={startGoogleSignInAction.bind(null, safeReturnTo)}>
            <button
              type="submit"
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] hover:bg-[#F7FAF8]"
            >
              <span>Continue with Google</span>
            </button>
          </form>
        ) : (
          <div className="flex items-start gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-2.5 text-xs text-[#3C5750]">
            <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#3C5750]" />
            <span>
              Google sign-in is disabled until Google OAuth client credentials are configured on the
              server.
            </span>
          </div>
        )}

        <div className="mt-6 space-y-2 border-t border-[#D8E4DE] pt-5 text-sm text-[#3C5750]">
          <p>
            New to QuickCart?{' '}
            <Link href="/register" className="font-semibold text-[#075E46] hover:underline">
              Create customer account
            </Link>
          </p>
          <p>
            Invited to the store or courier team?{' '}
            <Link href="/staff/activate" className="font-semibold text-[#075E46] hover:underline">
              Activate staff invite
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
