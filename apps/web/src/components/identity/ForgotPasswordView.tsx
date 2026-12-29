'use client';

import Link from 'next/link';
import { CheckCircle2, Mail } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { EmailSchema, type AcceptedResponse } from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';

export function ForgotPasswordView() {
  const emailRef = useRef<HTMLInputElement | null>(null);
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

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

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending || cooldownSeconds > 0) {
      return;
    }

    const parsed = EmailSchema.safeParse(email);
    if (!parsed.success) {
      setErrorState({ message: 'Enter a valid email address.' });
      emailRef.current?.focus();
      return;
    }

    setPending(true);
    setErrorState(null);

    try {
      await apiFetch<AcceptedResponse>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email: parsed.data },
      });
      setSubmitted(true);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 429 && error.retryAfterSeconds) {
          setCooldownSeconds(error.retryAfterSeconds);
        }
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to process request right now. Please try again.' });
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="mx-auto max-w-md py-4 sm:py-8">
      <section
        aria-labelledby="forgot-password-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Account recovery</p>
          <h1
            id="forgot-password-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Reset your password
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Enter the email address associated with your QuickCart account to request a single-use
            reset link.
          </p>
        </div>

        {errorState ? (
          <div className="mt-5">
            <FormErrorSummary
              message={errorState.message}
              correlationId={errorState.correlationId}
            />
          </div>
        ) : null}

        {submitted ? (
          <div
            role="status"
            className="mt-5 space-y-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
              <div className="space-y-1.5">
                <p className="font-semibold">Request received</p>
                <p className="leading-5">
                  If a password-enabled QuickCart account exists for that email address, a
                  single-use reset link has been sent.
                </p>
                <p className="text-xs leading-5">
                  If you originally created your account using Google sign-in without a password,
                  return to Sign in and continue with Google.
                </p>
              </div>
            </div>
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="forgot-email" className="block text-sm font-medium text-[#142B26]">
              Email address <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={emailRef}
              id="forgot-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={pending}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>

          <button
            type="submit"
            disabled={pending || cooldownSeconds > 0}
            className="qc-tabular inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            <Mail aria-hidden="true" className="h-4 w-4" />
            <span>
              {pending
                ? 'Sending reset link...'
                : cooldownSeconds > 0
                  ? `Wait ${cooldownSeconds}s to retry`
                  : 'Send reset link'}
            </span>
          </button>
        </form>

        <div className="mt-6 border-t border-[#D8E4DE] pt-5 text-sm text-[#3C5750]">
          Remembered your password?{' '}
          <Link href="/login" className="font-semibold text-[#075E46] hover:underline">
            Back to sign in
          </Link>
        </div>
      </section>
    </div>
  );
}
