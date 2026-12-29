'use client';

import Link from 'next/link';
import { CheckCircle2, Mail, UserPlus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import {
  EmailSchema,
  PASSWORD_POLICY,
  PasswordSchema,
  type ApiErrorDetail,
  type RegisterResponse,
} from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';
import { PasswordInput } from './PasswordInput';

export function RegisterView() {
  const nameRef = useRef<HTMLInputElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});
  const [summaryError, setSummaryError] = useState<{
    message: string;
    details?: ApiErrorDetail[];
    correlationId?: string;
  } | null>(null);
  const [submittedState, setSubmittedState] = useState<{
    email: string;
    verificationSent: boolean;
  } | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }

    const errors: {
      name?: string;
      email?: string;
      password?: string;
      confirmPassword?: string;
    } = {};

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      errors.name = 'Full name must be between 2 and 80 characters.';
    }

    const parsedEmail = EmailSchema.safeParse(email);
    if (!parsedEmail.success) {
      errors.email = 'Enter a valid email address.';
    }

    const parsedPassword = PasswordSchema.safeParse(password);
    if (!parsedPassword.success) {
      errors.password = parsedPassword.error.issues[0]?.message ?? PASSWORD_POLICY.description;
    }

    if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    if (
      errors.name ||
      errors.email ||
      errors.password ||
      errors.confirmPassword ||
      !parsedEmail.success ||
      !parsedPassword.success
    ) {
      setFieldErrors(errors);
      setSummaryError({
        message: 'Please correct the highlighted fields before continuing.',
        details: [
          ...(errors.name
            ? [{ field: 'name', code: 'VALIDATION_ERROR', message: errors.name }]
            : []),
          ...(errors.email
            ? [{ field: 'email', code: 'VALIDATION_ERROR', message: errors.email }]
            : []),
          ...(errors.password
            ? [{ field: 'password', code: 'VALIDATION_ERROR', message: errors.password }]
            : []),
          ...(errors.confirmPassword
            ? [
                {
                  field: 'confirmPassword',
                  code: 'VALIDATION_ERROR',
                  message: errors.confirmPassword,
                },
              ]
            : []),
        ],
      });

      if (errors.name) {
        nameRef.current?.focus();
      } else if (errors.email) {
        emailRef.current?.focus();
      } else if (errors.password) {
        passwordRef.current?.focus();
      } else if (errors.confirmPassword) {
        confirmPasswordRef.current?.focus();
      }
      return;
    }

    setFieldErrors({});
    setSummaryError(null);
    setPending(true);

    try {
      const response = await apiFetch<RegisterResponse>('/api/auth/register', {
        method: 'POST',
        body: {
          name: trimmedName,
          email: parsedEmail.data,
          password: parsedPassword.data,
        },
      });

      setSubmittedState({
        email: parsedEmail.data,
        verificationSent: response.data.verificationSent,
      });
      setPassword('');
      setConfirmPassword('');
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        const nextFieldErrors: typeof fieldErrors = {};
        for (const detail of error.details ?? []) {
          if (detail.field === 'name') nextFieldErrors.name = detail.message;
          if (detail.field === 'email') nextFieldErrors.email = detail.message;
          if (detail.field === 'password') nextFieldErrors.password = detail.message;
        }
        if (error.code === 'EMAIL_EXISTS') {
          nextFieldErrors.email = error.message;
        }
        setFieldErrors(nextFieldErrors);
        setSummaryError({
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setSummaryError({
          message: 'Registration failed unexpectedly. Please try again.',
        });
      }
    } finally {
      setPending(false);
    }
  };

  if (submittedState) {
    return (
      <div className="mx-auto max-w-md py-4 sm:py-8">
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]">
              <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
            </span>
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold text-[#142B26]">Verify your email address</h1>
              <p className="text-sm leading-6 text-[#3C5750]">
                Your customer account for{' '}
                <span className="font-semibold text-[#142B26]">{submittedState.email}</span> has
                been created.
              </p>
            </div>
          </div>

          <div className="mt-5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 py-3 text-sm text-[#3C5750]">
            {submittedState.verificationSent ? (
              <p className="flex items-start gap-2">
                <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]" />
                <span>
                  Open the verification link we sent to your inbox to activate your account before
                  placing orders.
                </span>
              </p>
            ) : (
              <p>
                Your verification email is queued for delivery. If it does not arrive shortly, use
                the resend option on the verification page.
              </p>
            )}
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href={`/verify-email?email=${encodeURIComponent(submittedState.email)}`}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Open verification page
            </Link>
            <Link
              href="/login"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Sign in
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-4 sm:py-8">
      <section
        aria-labelledby="register-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Customer registration</p>
          <h1
            id="register-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Create your QuickCart account
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Shop groceries with saved guest cart merge and verified order handover. Staff accounts
            are provisioned by store invitation only.
          </p>
        </div>

        {summaryError ? (
          <div className="mt-5">
            <FormErrorSummary
              message={summaryError.message}
              details={summaryError.details}
              correlationId={summaryError.correlationId}
              fieldIdMap={{
                name: 'register-name',
                email: 'register-email',
                password: 'register-password',
                confirmPassword: 'register-confirm-password',
              }}
            />
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="register-name" className="block text-sm font-medium text-[#142B26]">
              Full name <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={nameRef}
              id="register-name"
              name="name"
              type="text"
              autoComplete="name"
              required
              disabled={pending}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Aarav Sharma"
              aria-invalid={fieldErrors.name ? true : undefined}
              aria-describedby={fieldErrors.name ? 'register-name-error' : undefined}
              className={`min-h-[44px] w-full rounded-lg border bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] ${
                fieldErrors.name
                  ? 'border-[#B42318] focus:border-[#B42318]'
                  : 'border-[#D8E4DE] focus:border-[#075E46]'
              }`}
            />
            {fieldErrors.name ? (
              <p id="register-name-error" className="text-xs font-medium text-[#B42318]">
                {fieldErrors.name}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-email" className="block text-sm font-medium text-[#142B26]">
              Email address <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={emailRef}
              id="register-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={pending}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              aria-invalid={fieldErrors.email ? true : undefined}
              aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
              className={`min-h-[44px] w-full rounded-lg border bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] ${
                fieldErrors.email
                  ? 'border-[#B42318] focus:border-[#B42318]'
                  : 'border-[#D8E4DE] focus:border-[#075E46]'
              }`}
            />
            {fieldErrors.email ? (
              <p id="register-email-error" className="text-xs font-medium text-[#B42318]">
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <PasswordInput
            id="register-password"
            name="password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            placeholder="Create a strong password"
            helperText={PASSWORD_POLICY.description}
            required
            disabled={pending}
            error={fieldErrors.password}
            inputRef={passwordRef}
          />

          <PasswordInput
            id="register-confirm-password"
            name="confirmPassword"
            label="Confirm password"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            placeholder="Re-enter your password"
            required
            disabled={pending}
            error={fieldErrors.confirmPassword}
            inputRef={confirmPasswordRef}
          />

          <p className="text-xs leading-5 text-[#3C5750]">
            By registering, you agree to receive essential order and account verification notices.
          </p>

          <button
            type="submit"
            disabled={pending}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            <UserPlus aria-hidden="true" className="h-4 w-4" />
            <span>{pending ? 'Creating account...' : 'Create customer account'}</span>
          </button>
        </form>

        <div className="mt-6 border-t border-[#D8E4DE] pt-5 text-sm text-[#3C5750]">
          Already registered?{' '}
          <Link href="/login" className="font-semibold text-[#075E46] hover:underline">
            Sign in
          </Link>
        </div>
      </section>
    </div>
  );
}
