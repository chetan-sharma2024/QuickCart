'use client';

import Link from 'next/link';
import { CheckCircle2, Mail, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmailSchema, type AcceptedResponse, type VerifyEmailResponse } from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';

interface VerifyEmailViewProps {
  initialToken?: string;
  initialEmail?: string;
}

export function VerifyEmailView({ initialToken, initialEmail }: VerifyEmailViewProps) {
  const autoAttemptedRef = useRef(false);
  const [token, setToken] = useState(initialToken ?? '');
  const [email, setEmail] = useState(initialEmail ?? '');

  const [verifying, setVerifying] = useState(Boolean(initialToken));
  const [verifiedResult, setVerifiedResult] = useState<VerifyEmailResponse | null>(null);
  const [verifyError, setVerifyError] = useState<{
    code?: string;
    message: string;
    correlationId?: string;
  } | null>(null);

  const [resending, setResending] = useState(false);
  const [resendSuccess, setResendSuccess] = useState(false);
  const [resendError, setResendError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (cooldownSeconds <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [cooldownSeconds]);

  const runVerification = async (rawToken: string): Promise<void> => {
    const trimmed = rawToken.trim();
    if (trimmed.length < 16) {
      setVerifyError({
        code: 'TOKEN_INVALID',
        message: 'Enter a valid email verification token from your email link.',
      });
      setVerifying(false);
      return;
    }

    setVerifying(true);
    setVerifyError(null);

    try {
      const response = await apiFetch<VerifyEmailResponse>('/api/auth/verify-email', {
        method: 'POST',
        body: { token: trimmed },
      });
      setVerifiedResult(response.data);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setVerifyError({
          code: error.code,
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setVerifyError({
          message: 'Verification failed unexpectedly. Please request a fresh verification email.',
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    if (initialToken && !autoAttemptedRef.current) {
      autoAttemptedRef.current = true;
      if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
        window.history.replaceState({}, '', '/verify-email');
      }
      void runVerification(initialToken);
    }
  }, [initialToken]);

  const handleManualVerify = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (verifying) {
      return;
    }
    await runVerification(token);
  };

  const handleResend = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (resending || cooldownSeconds > 0) {
      return;
    }

    const parsedEmail = EmailSchema.safeParse(email);
    if (!parsedEmail.success) {
      setResendError({ message: 'Enter a valid email address to resend verification.' });
      return;
    }

    setResending(true);
    setResendError(null);
    setResendSuccess(false);

    try {
      await apiFetch<AcceptedResponse>('/api/auth/resend-verification', {
        method: 'POST',
        body: { email: parsedEmail.data },
      });
      setResendSuccess(true);
      setCooldownSeconds(60);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 429 && error.retryAfterSeconds) {
          setCooldownSeconds(error.retryAfterSeconds);
        }
        setResendError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setResendError({ message: 'Could not resend verification email right now.' });
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg space-y-6 py-4 sm:py-8">
      <section
        aria-labelledby="verify-email-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Email verification</p>
          <h1
            id="verify-email-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Verify your email address
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Verification binds your current email address to your QuickCart account.
          </p>
        </div>

        {verifying ? (
          <div
            role="status"
            className="mt-5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 py-3 text-sm text-[#142B26]"
          >
            Verifying your email link...
          </div>
        ) : null}

        {verifiedResult ? (
          <div className="mt-6 space-y-5">
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
            >
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
              <div className="space-y-1">
                <p className="font-semibold">Email verified</p>
                <p>
                  {verifiedResult.status === 'Active'
                    ? 'Your account is now Active. You can sign in and place orders.'
                    : 'Your email is verified. Complete remaining profile verification in Account settings.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <Link
                href="/login"
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                Continue to sign in
              </Link>
              <Link
                href="/account"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Open account
              </Link>
            </div>
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {verifyError ? (
              <FormErrorSummary
                title={
                  verifyError.code === 'TOKEN_EXPIRED_OR_USED'
                    ? 'Verification link expired or already used'
                    : 'Verification failed'
                }
                message={verifyError.message}
                correlationId={verifyError.correlationId}
              />
            ) : null}

            <form onSubmit={(event) => void handleManualVerify(event)} className="space-y-3">
              <label htmlFor="verify-token" className="block text-sm font-medium text-[#142B26]">
                Verification token
              </label>
              <input
                id="verify-token"
                name="token"
                type="text"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                disabled={verifying}
                placeholder="Paste token from verification email"
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 font-mono text-sm text-[#142B26] placeholder:font-sans placeholder:text-[#667D77] focus:border-[#075E46]"
              />
              <button
                type="submit"
                disabled={verifying}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <span>{verifying ? 'Verifying...' : 'Verify email token'}</span>
              </button>
            </form>

            <div className="border-t border-[#D8E4DE] pt-5">
              <h2 className="text-base font-semibold text-[#142B26]">Resend verification email</h2>
              <p className="mt-1 text-xs leading-5 text-[#3C5750]">
                Request a fresh single-use link if your prior email expired or was misplaced.
              </p>

              {resendError ? (
                <div className="mt-3">
                  <FormErrorSummary
                    message={resendError.message}
                    correlationId={resendError.correlationId}
                  />
                </div>
              ) : null}

              {resendSuccess ? (
                <div
                  role="status"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3.5 py-3 text-xs text-[#0E4E31]"
                >
                  <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
                  <span>
                    If an eligible unverified account matches that address, a fresh verification
                    email has been sent.
                  </span>
                </div>
              ) : null}

              <form
                onSubmit={(event) => void handleResend(event)}
                noValidate
                className="mt-3 space-y-3"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="resend-email"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Email address
                  </label>
                  <input
                    id="resend-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="name@example.com"
                    disabled={resending}
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={resending || cooldownSeconds > 0}
                  className="qc-tabular inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
                >
                  <RefreshCw aria-hidden="true" className="h-4 w-4" />
                  <span>
                    {resending
                      ? 'Sending...'
                      : cooldownSeconds > 0
                        ? `Wait ${cooldownSeconds}s to resend`
                        : 'Resend verification email'}
                  </span>
                </button>
              </form>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
