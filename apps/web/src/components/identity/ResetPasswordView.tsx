'use client';

import Link from 'next/link';
import { CheckCircle2, KeyRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PASSWORD_POLICY, PasswordSchema, type ResetPasswordResponse } from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';
import { PasswordInput } from './PasswordInput';

interface ResetPasswordViewProps {
  initialToken?: string;
}

export function ResetPasswordView({ initialToken }: ResetPasswordViewProps) {
  const tokenRef = useRef<HTMLInputElement | null>(null);
  const newPasswordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);

  const [token, setToken] = useState(initialToken ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    token?: string;
    newPassword?: string;
    confirmPassword?: string;
  }>({});
  const [summaryError, setSummaryError] = useState<{
    code?: string;
    message: string;
    correlationId?: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState({}, '', '/reset-password');
    }
  }, []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }

    const errors: typeof fieldErrors = {};
    const trimmedToken = token.trim();
    if (trimmedToken.length < 16) {
      errors.token = 'Enter a valid password reset token.';
    }

    const parsedPass = PasswordSchema.safeParse(newPassword);
    if (!parsedPass.success) {
      errors.newPassword = parsedPass.error.issues[0]?.message ?? PASSWORD_POLICY.description;
    }
    if (confirmPassword !== newPassword) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    if (errors.token || errors.newPassword || errors.confirmPassword) {
      setFieldErrors(errors);
      setSummaryError({ message: 'Please review the highlighted fields below.' });
      if (errors.token) {
        tokenRef.current?.focus();
      } else if (errors.newPassword) {
        newPasswordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
      return;
    }

    setFieldErrors({});
    setSummaryError(null);
    setPending(true);

    try {
      await apiFetch<ResetPasswordResponse>('/api/auth/reset-password', {
        method: 'POST',
        body: {
          token: trimmedToken,
          newPassword: parsedPass.data,
        },
      });
      setResetDone(true);
      setNewPassword('');
      setConfirmPassword('');
      setToken('');
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setSummaryError({
          code: error.code,
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setSummaryError({ message: 'Could not reset password right now. Please try again.' });
      }
    } finally {
      setPending(false);
    }
  };

  if (resetDone) {
    return (
      <div className="mx-auto max-w-md py-4 sm:py-8">
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]">
              <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
            </span>
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold text-[#142B26]">Password updated</h1>
              <p className="text-sm leading-6 text-[#3C5750]">
                Your password has been changed and all existing sessions across devices have been
                signed out.
              </p>
            </div>
          </div>

          <div className="mt-6">
            <Link
              href="/login?reason=password_reset"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Sign in with new password
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-4 sm:py-8">
      <section
        aria-labelledby="reset-password-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Account recovery</p>
          <h1
            id="reset-password-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Choose a new password
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Resetting your password immediately revokes all active QuickCart sessions.
          </p>
        </div>

        {summaryError ? (
          <div className="mt-5 space-y-2">
            <FormErrorSummary
              message={summaryError.message}
              correlationId={summaryError.correlationId}
            />
            {summaryError.code === 'TOKEN_EXPIRED_OR_USED' ||
            summaryError.code === 'TOKEN_INVALID' ? (
              <Link
                href="/forgot-password"
                className="inline-block text-sm font-semibold text-[#075E46] hover:underline"
              >
                Request a new password reset link
              </Link>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-6 space-y-4">
          {!initialToken ? (
            <div className="space-y-1.5">
              <label htmlFor="reset-token" className="block text-sm font-medium text-[#142B26]">
                Reset token <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                ref={tokenRef}
                id="reset-token"
                name="token"
                type="text"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                disabled={pending}
                placeholder="Paste reset token from email"
                aria-invalid={fieldErrors.token ? true : undefined}
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 font-mono text-sm text-[#142B26] placeholder:font-sans placeholder:text-[#667D77] focus:border-[#075E46]"
              />
              {fieldErrors.token ? (
                <p className="text-xs font-medium text-[#B42318]">{fieldErrors.token}</p>
              ) : null}
            </div>
          ) : null}

          <PasswordInput
            id="reset-new-password"
            name="newPassword"
            label="New password"
            value={newPassword}
            onChange={setNewPassword}
            autoComplete="new-password"
            helperText={PASSWORD_POLICY.description}
            required
            disabled={pending}
            error={fieldErrors.newPassword}
            inputRef={newPasswordRef}
          />

          <PasswordInput
            id="reset-confirm-password"
            name="confirmPassword"
            label="Confirm new password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            required
            disabled={pending}
            error={fieldErrors.confirmPassword}
            inputRef={confirmPasswordRef}
          />

          <button
            type="submit"
            disabled={pending}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            <KeyRound aria-hidden="true" className="h-4 w-4" />
            <span>{pending ? 'Updating password...' : 'Reset password'}</span>
          </button>
        </form>
      </section>
    </div>
  );
}
