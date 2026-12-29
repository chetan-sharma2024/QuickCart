'use client';

import Link from 'next/link';
import { CheckCircle2, UserCheck } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  PASSWORD_POLICY,
  PasswordSchema,
  PhoneE164Schema,
  type StaffActivateResponse,
} from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';
import { PasswordInput } from './PasswordInput';

interface StaffActivateViewProps {
  initialToken?: string;
}

export function StaffActivateView({ initialToken }: StaffActivateViewProps) {
  const tokenRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const phoneRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);

  const [token, setToken] = useState(initialToken ?? '');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [activated, setActivated] = useState<StaffActivateResponse | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    token?: string;
    name?: string;
    phone?: string;
    password?: string;
    confirmPassword?: string;
  }>({});
  const [summaryError, setSummaryError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState({}, '', '/staff/activate');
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
      errors.token = 'Enter the staff invitation token from your email.';
    }
    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      errors.name = 'Full name must be between 2 and 80 characters.';
    }
    const parsedPhone = PhoneE164Schema.safeParse(phone.trim());
    if (!parsedPhone.success) {
      errors.phone = 'Enter a valid E.164 phone number (e.g. +919876543210).';
    }
    const parsedPassword = PasswordSchema.safeParse(password);
    if (!parsedPassword.success) {
      errors.password = parsedPassword.error.issues[0]?.message ?? PASSWORD_POLICY.description;
    }
    if (confirmPassword !== password) {
      errors.confirmPassword = 'Passwords do not match.';
    }

    if (errors.token || errors.name || errors.phone || errors.password || errors.confirmPassword) {
      setFieldErrors(errors);
      setSummaryError({ message: 'Please review the highlighted invitation fields.' });
      if (errors.token) tokenRef.current?.focus();
      else if (errors.name) nameRef.current?.focus();
      else if (errors.phone) phoneRef.current?.focus();
      else if (errors.password) passwordRef.current?.focus();
      else confirmPasswordRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setSummaryError(null);
    setPending(true);

    try {
      const response = await apiFetch<StaffActivateResponse>('/api/auth/staff/activate', {
        method: 'POST',
        body: {
          token: trimmedToken,
          name: trimmedName,
          phone: parsedPhone.data,
          password: parsedPassword.data,
        },
      });
      setActivated(response.data);
      setPassword('');
      setConfirmPassword('');
      setToken('');
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setSummaryError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setSummaryError({ message: 'Staff activation failed unexpectedly. Please try again.' });
      }
    } finally {
      setPending(false);
    }
  };

  if (activated) {
    return (
      <div className="mx-auto max-w-md py-4 sm:py-8">
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]">
              <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
            </span>
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold text-[#142B26]">Credentials saved</h1>
              <p className="text-sm leading-6 text-[#3C5750]">
                {activated.verificationRequired
                  ? 'Next, sign in with your email and password and complete 6-digit SMS verification to finish activating your staff account.'
                  : 'Your staff account is active. Sign in to access your role workspace.'}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/login?returnTo=%2Faccount%2Fverify-phone"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Sign in and verify phone
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-4 sm:py-8">
      <section
        aria-labelledby="staff-activate-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Staff onboarding (A08)</p>
          <h1
            id="staff-activate-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Activate staff invitation
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Set your name, verified E.164 contact phone, and password. Your assigned staff role
            comes strictly from the store invitation.
          </p>
        </div>

        {summaryError ? (
          <div className="mt-5">
            <FormErrorSummary
              message={summaryError.message}
              correlationId={summaryError.correlationId}
            />
          </div>
        ) : null}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate className="mt-6 space-y-4">
          {!initialToken ? (
            <div className="space-y-1.5">
              <label htmlFor="invite-token" className="block text-sm font-medium text-[#142B26]">
                Invitation token <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                ref={tokenRef}
                id="invite-token"
                type="text"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                disabled={pending}
                placeholder="Paste invitation token"
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 font-mono text-sm text-[#142B26] placeholder:font-sans placeholder:text-[#667D77] focus:border-[#075E46]"
              />
              {fieldErrors.token ? (
                <p className="text-xs font-medium text-[#B42318]">{fieldErrors.token}</p>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label htmlFor="staff-name" className="block text-sm font-medium text-[#142B26]">
              Full name <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={nameRef}
              id="staff-name"
              type="text"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={pending}
              placeholder="Riya Verma"
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
            {fieldErrors.name ? (
              <p className="text-xs font-medium text-[#B42318]">{fieldErrors.name}</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="staff-phone" className="block text-sm font-medium text-[#142B26]">
              Mobile number (E.164) <span className="text-xs text-[#B42318]">(Required)</span>
            </label>
            <input
              ref={phoneRef}
              id="staff-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              disabled={pending}
              placeholder="+919876543210"
              className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
            {fieldErrors.phone ? (
              <p className="text-xs font-medium text-[#B42318]">{fieldErrors.phone}</p>
            ) : null}
          </div>

          <PasswordInput
            id="staff-password"
            name="password"
            label="Password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            helperText={PASSWORD_POLICY.description}
            required
            disabled={pending}
            error={fieldErrors.password}
            inputRef={passwordRef}
          />

          <PasswordInput
            id="staff-confirm-password"
            name="confirmPassword"
            label="Confirm password"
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
            <UserCheck aria-hidden="true" className="h-4 w-4" />
            <span>{pending ? 'Activating...' : 'Complete staff setup'}</span>
          </button>
        </form>

        <div className="mt-6 border-t border-[#D8E4DE] pt-5 text-sm text-[#3C5750]">
          Already activated?{' '}
          <Link href="/login" className="font-semibold text-[#075E46] hover:underline">
            Sign in
          </Link>
        </div>
      </section>
    </div>
  );
}
