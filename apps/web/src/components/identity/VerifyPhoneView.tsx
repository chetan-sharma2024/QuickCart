'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Send, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  OtpCodeSchema,
  type PhoneCodeResponse,
  type UserSelf,
  type VerifyPhoneResponse,
} from '@quickcart/contracts';
import {
  ApiRequestError,
  apiFetch,
  clearClientSensitiveState,
  formatUtcDateTime,
} from '@/lib/client/api';
import { FormErrorSummary } from './FormErrorSummary';
import { OtpInput } from './OtpInput';

interface VerifyPhoneViewProps {
  initialProfile: UserSelf;
}

export function VerifyPhoneView({ initialProfile }: VerifyPhoneViewProps) {
  const router = useRouter();
  const otpInputRef = useRef<HTMLInputElement | null>(null);

  const [profile, setProfile] = useState<UserSelf>(initialProfile);
  const [otpCode, setOtpCode] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [codeSentNotice, setCodeSentNotice] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [verifiedAtIso, setVerifiedAtIso] = useState<string | null>(initialProfile.phoneVerifiedAt);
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

  const handleSendCode = async (): Promise<void> => {
    if (sendingCode || cooldownSeconds > 0 || !profile.phone) {
      return;
    }

    setSendingCode(true);
    setErrorState(null);
    setCodeSentNotice(false);

    try {
      const response = await apiFetch<PhoneCodeResponse>('/api/users/me/phone-code', {
        method: 'POST',
      });
      setCodeSentNotice(true);
      setCooldownSeconds(response.data.retryAfterSeconds);
      otpInputRef.current?.focus();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        if (error.status === 429 && error.retryAfterSeconds) {
          setCooldownSeconds(error.retryAfterSeconds);
        }
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Could not send phone verification code right now.' });
      }
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerify = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (verifying || !profile.phone) {
      return;
    }

    const parsed = OtpCodeSchema.safeParse(otpCode);
    if (!parsed.success) {
      setErrorState({ message: 'Enter the exact 6-digit numeric verification code.' });
      otpInputRef.current?.focus();
      return;
    }

    setVerifying(true);
    setErrorState(null);

    try {
      const response = await apiFetch<VerifyPhoneResponse>('/api/users/me/verify-phone', {
        method: 'POST',
        body: { code: parsed.data },
      });

      setVerifiedAtIso(response.data.phoneVerifiedAt);
      setOtpCode('');
      try {
        const refreshed = await apiFetch<UserSelf>('/api/users/me');
        setProfile(refreshed.data);
      } catch {
        // Non-blocking refresh
      }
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
        setErrorState({ message: 'Verification failed unexpectedly. Please try again.' });
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg py-4 sm:py-8">
      <section
        aria-labelledby="verify-phone-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white p-6 sm:p-8"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-[#3C5750]">Phone verification (A07)</p>
          <h1
            id="verify-phone-heading"
            className="text-2xl font-semibold tracking-tight text-[#142B26]"
          >
            Verify mobile number
          </h1>
          <p className="text-sm leading-6 text-[#3C5750]">
            Verified phone numbers are required before customer checkout and courier trip
            assignment.
          </p>
        </div>

        {!profile.phone ? (
          <div className="mt-6 space-y-4">
            <FormErrorSummary
              title="Phone number required"
              message="Save your phone number in E.164 format (for example +919876543210) on your Account page before requesting a verification code."
            />
            <Link
              href="/account"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Add phone in Account settings
            </Link>
          </div>
        ) : (
          <div className="mt-6 space-y-5">
            <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 py-3 text-sm">
              <p className="text-xs font-medium text-[#3C5750]">Current profile number</p>
              <p className="qc-tabular mt-0.5 font-semibold text-[#142B26]">{profile.phone}</p>
            </div>

            {verifiedAtIso ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
              >
                <CheckCircle2
                  aria-hidden="true"
                  className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]"
                />
                <div className="space-y-1">
                  <p className="font-semibold">Phone number verified</p>
                  <p className="qc-tabular text-xs">
                    Verified on {formatUtcDateTime(verifiedAtIso)}.
                  </p>
                </div>
              </div>
            ) : null}

            {errorState ? (
              <FormErrorSummary
                message={errorState.message}
                correlationId={errorState.correlationId}
              />
            ) : null}

            {codeSentNotice ? (
              <div
                role="status"
                className="rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-xs text-[#0E4E31]"
              >
                A 6-digit verification code has been dispatched to {profile.phone}.
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleSendCode()}
                disabled={sendingCode || cooldownSeconds > 0}
                className="qc-tabular inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
              >
                <Send aria-hidden="true" className="h-4 w-4" />
                <span>
                  {sendingCode
                    ? 'Sending code...'
                    : cooldownSeconds > 0
                      ? `Resend in ${cooldownSeconds}s`
                      : 'Send verification code'}
                </span>
              </button>
            </div>

            <form
              onSubmit={(event) => void handleVerify(event)}
              noValidate
              className="space-y-4 border-t border-[#D8E4DE] pt-5"
            >
              <OtpInput
                id="phone-otp-code"
                label="6-digit SMS code"
                value={otpCode}
                onChange={setOtpCode}
                disabled={verifying}
                inputRef={otpInputRef}
              />

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={verifying}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                  <span>{verifying ? 'Verifying...' : 'Verify phone number'}</span>
                </button>
                <Link
                  href={profile.role === 'delivery' ? '/delivery/profile' : '/account'}
                  className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
                >
                  {profile.role === 'delivery' ? 'Back to courier profile' : 'Back to account'}
                </Link>
              </div>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
