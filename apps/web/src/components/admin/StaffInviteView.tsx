'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, MailPlus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import {
  EmailSchema,
  PhoneE164Schema,
  type StaffInviteResponse,
  type StaffRole,
} from '@quickcart/contracts';
import {
  ApiRequestError,
  apiFetch,
  clearClientSensitiveState,
  formatUtcDateTime,
} from '@/lib/client/api';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';

function createClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const randHex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `invite-${Date.now()}-${randHex}`;
}

export function StaffInviteView() {
  const router = useRouter();
  const emailRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const phoneRef = useRef<HTMLInputElement | null>(null);

  const [role, setRole] = useState<StaffRole>('delivery');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createClientIdempotencyKey());

  const [pending, setPending] = useState(false);
  const [inviteResult, setInviteResult] = useState<StaffInviteResponse | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string;
    name?: string;
    phone?: string;
  }>({});
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const rotateKey = (): void => {
    setIdempotencyKey(createClientIdempotencyKey());
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (pending) {
      return;
    }

    const errors: typeof fieldErrors = {};
    const parsedEmail = EmailSchema.safeParse(email);
    if (!parsedEmail.success) {
      errors.email = 'Enter a valid staff email address.';
    }
    const trimmedName = name.trim();
    if (trimmedName.length > 0 && (trimmedName.length < 2 || trimmedName.length > 80)) {
      errors.name = 'Name must be between 2 and 80 characters when provided.';
    }
    const trimmedPhone = phone.trim();
    let normalizedPhone: string | undefined;
    if (trimmedPhone.length > 0) {
      const parsedPhone = PhoneE164Schema.safeParse(trimmedPhone);
      if (!parsedPhone.success) {
        errors.phone = 'Enter phone in E.164 format (for example +919876543210).';
      } else {
        normalizedPhone = parsedPhone.data;
      }
    }

    if (errors.email || errors.name || errors.phone) {
      setFieldErrors(errors);
      setErrorState({ message: 'Please fix the highlighted fields before sending invite.' });
      if (errors.email) emailRef.current?.focus();
      else if (errors.name) nameRef.current?.focus();
      else phoneRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setErrorState(null);
    setPending(true);

    try {
      const response = await apiFetch<StaffInviteResponse>('/api/admin/staff/invite', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: {
          email: parsedEmail.data,
          role,
          ...(trimmedName.length >= 2 ? { name: trimmedName } : {}),
          ...(normalizedPhone ? { phone: normalizedPhone } : {}),
        },
      });
      setInviteResult(response.data);
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({
          message: 'Could not send invitation right now. Retrying preserves the same request key.',
        });
      }
    } finally {
      setPending(false);
    }
  };

  const handleResetForm = (): void => {
    setInviteResult(null);
    setEmail('');
    setName('');
    setPhone('');
    setFieldErrors({});
    setErrorState(null);
    rotateKey();
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link
          href="/admin/users"
          className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-medium text-[#075E46] hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          <span>Back to users directory</span>
        </Link>
      </div>

      <section
        aria-labelledby="invite-staff-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-[#3C5750]">Staff onboarding (M15)</p>
          <h1
            id="invite-staff-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Invite store or courier staff
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Invited staff start in Pending activation until they claim their single-use invitation
            link, set credentials, and verify their mobile number via 6-digit OTP.
          </p>
        </div>

        {inviteResult ? (
          <div className="mt-6 space-y-5">
            <div
              role="status"
              className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
            >
              <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
              <div className="space-y-1">
                <p className="font-semibold">Staff invitation queued for delivery</p>
                <p className="text-xs">
                  Account ID: <span className="font-mono">{inviteResult.userId}</span> · Status:{' '}
                  <span className="font-semibold">{inviteResult.status}</span>
                </p>
                <p className="qc-tabular text-xs">
                  Invitation expires: {formatUtcDateTime(inviteResult.inviteExpiresAt)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleResetForm}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                Invite another staff member
              </button>
              <Link
                href="/admin/users"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Return to user directory
              </Link>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(event) => void handleSubmit(event)}
            noValidate
            className="mt-6 space-y-5"
          >
            {errorState ? (
              <FormErrorSummary
                message={errorState.message}
                correlationId={errorState.correlationId}
              />
            ) : null}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-[#142B26]">
                Staff role <span className="text-xs text-[#B42318]">(Required)</span>
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <label
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border p-3.5 text-sm ${
                    role === 'delivery'
                      ? 'border-[#075E46] bg-[#EBF5F0]'
                      : 'border-[#D8E4DE] bg-white hover:border-[#075E46]'
                  }`}
                >
                  <input
                    type="radio"
                    name="staff-role"
                    value="delivery"
                    checked={role === 'delivery'}
                    onChange={() => {
                      setRole('delivery');
                      rotateKey();
                    }}
                    disabled={pending}
                    className="mt-1 accent-[#075E46]"
                  />
                  <div>
                    <p className="font-semibold text-[#142B26]">Delivery Partner</p>
                    <p className="text-xs text-[#3C5750]">
                      Claims broadcast offers and completes OTP handovers.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-lg border p-3.5 text-sm ${
                    role === 'admin'
                      ? 'border-[#075E46] bg-[#EBF5F0]'
                      : 'border-[#D8E4DE] bg-white hover:border-[#075E46]'
                  }`}
                >
                  <input
                    type="radio"
                    name="staff-role"
                    value="admin"
                    checked={role === 'admin'}
                    onChange={() => {
                      setRole('admin');
                      rotateKey();
                    }}
                    disabled={pending}
                    className="mt-1 accent-[#075E46]"
                  />
                  <div>
                    <p className="font-semibold text-[#142B26]">Store Admin</p>
                    <p className="text-xs text-[#3C5750]">
                      Manages catalog, dispatch, finance, and staff access.
                    </p>
                  </div>
                </label>
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <label
                htmlFor="staff-invite-email"
                className="block text-sm font-medium text-[#142B26]"
              >
                Work email address <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                ref={emailRef}
                id="staff-invite-email"
                type="email"
                required
                disabled={pending}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  rotateKey();
                }}
                placeholder="staff.member@quickcart.local"
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
              />
              {fieldErrors.email ? (
                <p className="text-xs font-medium text-[#B42318]">{fieldErrors.email}</p>
              ) : null}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="staff-invite-name"
                  className="block text-sm font-medium text-[#142B26]"
                >
                  Full name (optional)
                </label>
                <input
                  ref={nameRef}
                  id="staff-invite-name"
                  type="text"
                  disabled={pending}
                  value={name}
                  onChange={(event) => {
                    setName(event.target.value);
                    rotateKey();
                  }}
                  placeholder="Riya Verma"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                />
                {fieldErrors.name ? (
                  <p className="text-xs font-medium text-[#B42318]">{fieldErrors.name}</p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="staff-invite-phone"
                  className="block text-sm font-medium text-[#142B26]"
                >
                  Mobile number E.164 (optional)
                </label>
                <input
                  ref={phoneRef}
                  id="staff-invite-phone"
                  type="tel"
                  disabled={pending}
                  value={phone}
                  onChange={(event) => {
                    setPhone(event.target.value);
                    rotateKey();
                  }}
                  placeholder="+919876543210"
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                />
                {fieldErrors.phone ? (
                  <p className="text-xs font-medium text-[#B42318]">{fieldErrors.phone}</p>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={pending}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                <MailPlus aria-hidden="true" className="h-4 w-4" />
                <span>{pending ? 'Sending invitation...' : 'Send staff invitation'}</span>
              </button>
              <Link
                href="/admin/users"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Cancel
              </Link>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
