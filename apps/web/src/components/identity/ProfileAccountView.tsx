'use client';

import { signOut } from 'next-auth/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  EmailSchema,
  MEDIA_ALLOWED_MIME_TYPES,
  PhoneE164Schema,
  type MediaUploadResponse,
  type UserSelf,
} from '@quickcart/contracts';
import { UserAvatarImage } from '@/components/catalog/ProductMediaImage';
import { MediaImageUploader } from '@/components/media/MediaImageUploader';
import type { MediaUploadPolicy } from '@/lib/server/catalog-loaders';
import {
  ApiRequestError,
  apiFetch,
  clearClientSensitiveState,
  formatUtcDateTime,
} from '@/lib/client/api';
import { startGoogleAccountLinkAction } from '@/lib/server/auth-actions';
import { FormErrorSummary } from './FormErrorSummary';

interface ProfileAccountViewProps {
  initialProfile: UserSelf;
  googleEnabled: boolean;
  uploadPolicy?: MediaUploadPolicy;
  mode?: 'account' | 'courier';
  banner?: string;
}

const DEFAULT_AVATAR_POLICY: MediaUploadPolicy = {
  configured: false,
  maxUploadBytes: 5 * 1024 * 1024,
  allowedMimeTypes: MEDIA_ALLOWED_MIME_TYPES,
};

const ROLE_LABELS: Record<UserSelf['role'], string> = {
  customer: 'Customer',
  admin: 'Store Admin',
  delivery: 'Delivery Partner',
};

export function ProfileAccountView({
  initialProfile,
  googleEnabled,
  uploadPolicy = DEFAULT_AVATAR_POLICY,
  mode = 'account',
  banner,
}: ProfileAccountViewProps) {
  const router = useRouter();
  const [profile, setProfile] = useState<UserSelf>(initialProfile);
  const [name, setName] = useState(initialProfile.name);
  const [email, setEmail] = useState(initialProfile.email);
  const [phone, setPhone] = useState(initialProfile.phone ?? '');
  const [pendingAvatarUpload, setPendingAvatarUpload] = useState<MediaUploadResponse | null>(null);
  const [removeAvatarRequested, setRemoveAvatarRequested] = useState(false);

  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [linkingGoogle, setLinkingGoogle] = useState(false);

  const [saveMessage, setSaveMessage] = useState<string | null>(
    banner === 'googleLinked' ? 'Google sign-in has been linked to your QuickCart account.' : null,
  );
  const [conflictDetected, setConflictDetected] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(
    banner === 'googleConflict'
      ? {
          message:
            'This Google account could not be linked because it is already connected to another QuickCart profile.',
        }
      : null,
  );

  const refreshProfile = async (): Promise<void> => {
    setRefreshing(true);
    setErrorState(null);
    setConflictDetected(false);
    try {
      const res = await apiFetch<UserSelf>('/api/users/me');
      setProfile(res.data);
      setName(res.data.name);
      setEmail(res.data.email);
      setPhone(res.data.phone ?? '');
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
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) {
      return;
    }

    const trimmedName = name.trim();
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      setErrorState({ message: 'Full name must be between 2 and 80 characters.' });
      return;
    }

    const parsedEmail = EmailSchema.safeParse(email);
    if (!parsedEmail.success) {
      setErrorState({ message: 'Enter a valid email address.' });
      return;
    }

    const trimmedPhone = phone.trim();
    let normalizedPhone: string | null = null;
    if (trimmedPhone.length > 0) {
      const parsedPhone = PhoneE164Schema.safeParse(trimmedPhone);
      if (!parsedPhone.success) {
        setErrorState({
          message: 'Phone number must be valid E.164 format (for example +919876543210).',
        });
        return;
      }
      normalizedPhone = parsedPhone.data;
    }

    setSaving(true);
    setSaveMessage(null);
    setErrorState(null);
    setConflictDetected(false);

    try {
      const emailChanged = parsedEmail.data.toLowerCase() !== profile.email.toLowerCase();
      const res = await apiFetch<UserSelf>('/api/users/me', {
        method: 'PATCH',
        body: {
          name: trimmedName,
          email: parsedEmail.data,
          phone: normalizedPhone,
          ...(removeAvatarRequested
            ? { avatarUploadRef: null }
            : pendingAvatarUpload
              ? { avatarUploadRef: pendingAvatarUpload.uploadRef }
              : {}),
          expectedVersion: profile.version,
        },
      });

      setProfile(res.data);
      setName(res.data.name);
      setEmail(res.data.email);
      setPhone(res.data.phone ?? '');
      setPendingAvatarUpload(null);
      setRemoveAvatarRequested(false);

      if (emailChanged) {
        setSaveMessage(
          'Profile saved. Because your email changed, active sessions were rotated—sign in again and verify your new email address.',
        );
      } else {
        setSaveMessage('Profile changes saved.');
      }
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        if (error.code === 'VERSION_CONFLICT') {
          setConflictDetected(true);
        }
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to save profile changes right now.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleLinkGoogle = async (): Promise<void> => {
    setLinkingGoogle(true);
    setErrorState(null);
    const result = await startGoogleAccountLinkAction();
    if (result?.error) {
      setErrorState({ message: result.error });
      setLinkingGoogle(false);
    }
  };

  const handleSignOut = async (): Promise<void> => {
    setSigningOut(true);
    clearClientSensitiveState();
    await signOut({ redirect: false });
    router.push('/login');
    router.refresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <UserAvatarImage src={profile.avatarUrl} name={profile.name} size="md" />
          <div className="space-y-1">
            <p className="text-xs font-medium text-[#3C5750]">
              {mode === 'courier'
                ? 'Delivery Partner Profile (D07)'
                : 'Account & Verification (A06)'}
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">{profile.name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#3C5750]">
              <span className="font-medium text-[#142B26]">{ROLE_LABELS[profile.role]}</span>
              <span aria-hidden="true">·</span>
              <span>Status: {profile.status}</span>
              <span aria-hidden="true">·</span>
              <span className="qc-tabular">Version {profile.version}</span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleSignOut()}
          disabled={signingOut}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#B42318] hover:text-[#B42318] disabled:opacity-60"
        >
          <LogOut aria-hidden="true" className="h-4 w-4" />
          <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
        </button>
      </div>

      {profile.status === 'PendingActivation' ? (
        <div
          role="note"
          className="flex items-start gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3.5 text-sm text-[#7C4100]"
        >
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          <div className="space-y-1">
            <p className="font-semibold">Verification incomplete</p>
            <p className="text-xs leading-5">
              {profile.role === 'customer'
                ? 'Verify your email address to activate your account before checkout.'
                : 'Complete both email verification and 6-digit phone OTP verification to activate staff operations.'}
            </p>
          </div>
        </div>
      ) : null}

      {saveMessage ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
          <span>{saveMessage}</span>
        </div>
      ) : null}

      {errorState ? (
        <div className="space-y-3">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          {conflictDetected ? (
            <button
              type="button"
              onClick={() => void refreshProfile()}
              disabled={refreshing}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              <span>{refreshing ? 'Refreshing...' : 'Load latest profile'}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section
          aria-labelledby="profile-edit-heading"
          className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
        >
          <h2 id="profile-edit-heading" className="text-lg font-semibold text-[#142B26]">
            Profile details
          </h2>
          <p className="mt-1 text-xs leading-5 text-[#3C5750]">
            Role and account status are controlled by server policy. Changing email or phone resets
            verification for the updated contact.
          </p>

          <form onSubmit={(event) => void handleSave(event)} noValidate className="mt-5 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="block text-xs font-medium text-[#3C5750]">Account role</span>
                <p className="min-h-[44px] rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-2.5 text-sm font-medium text-[#142B26]">
                  {ROLE_LABELS[profile.role]}
                </p>
              </div>
              <div className="space-y-1">
                <span className="block text-xs font-medium text-[#3C5750]">Account status</span>
                <p className="min-h-[44px] rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-2.5 text-sm font-medium text-[#142B26]">
                  {profile.status}
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-name" className="block text-sm font-medium text-[#142B26]">
                Full name <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                id="profile-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={saving}
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] focus:border-[#075E46]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-email" className="block text-sm font-medium text-[#142B26]">
                Email address <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                id="profile-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={saving}
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] focus:border-[#075E46]"
              />
              <p className="text-xs text-[#3C5750]">
                Changing email clears verification and signs out active sessions.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="profile-phone" className="block text-sm font-medium text-[#142B26]">
                Phone number (E.164)
              </label>
              <input
                id="profile-phone"
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+919876543210"
                disabled={saving}
                className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
              />
              <p className="text-xs text-[#3C5750]">
                Verified phone is required at checkout and for courier dispatch eligibility.
              </p>
            </div>

            <MediaImageUploader
              purpose="avatar"
              label="Profile photo"
              entityName={name || profile.name}
              policy={uploadPolicy}
              committedImageUrl={profile.avatarUrl}
              pendingUpload={pendingAvatarUpload}
              pendingRemoval={removeAvatarRequested}
              disabled={saving}
              onUploaded={(uploaded) => {
                setPendingAvatarUpload(uploaded);
                setRemoveAvatarRequested(false);
              }}
              onClearPending={() => setPendingAvatarUpload(null)}
              onToggleRemoveCommitted={() => {
                setRemoveAvatarRequested((prev) => !prev);
                setPendingAvatarUpload(null);
              }}
            />

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                {saving ? 'Saving changes...' : 'Save profile'}
              </button>
              <button
                type="button"
                onClick={() => void refreshProfile()}
                disabled={refreshing || saving}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
                <span>Refresh</span>
              </button>
            </div>
          </form>
        </section>

        <div className="space-y-6">
          <section
            aria-labelledby="contact-verification-heading"
            className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
          >
            <h2 id="contact-verification-heading" className="text-lg font-semibold text-[#142B26]">
              Contact verification
            </h2>

            <div className="mt-4 space-y-4">
              <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-medium text-[#142B26]">
                    <Mail aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                    <span>Email</span>
                  </span>
                  {profile.emailVerifiedAt ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
                      <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Verified</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#F6D3A8] bg-[#FEF6EE] px-2 py-0.5 text-xs font-semibold text-[#8A4A00]">
                      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Unverified</span>
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-xs text-[#3C5750]">
                  {profile.emailVerifiedAt
                    ? `Verified ${formatUtcDateTime(profile.emailVerifiedAt)}`
                    : 'Verify your email address to complete activation.'}
                </p>
                {!profile.emailVerifiedAt ? (
                  <Link
                    href={`/verify-email?email=${encodeURIComponent(profile.email)}`}
                    className="mt-2.5 inline-flex min-h-[36px] items-center text-xs font-semibold text-[#075E46] hover:underline"
                  >
                    Verify email now
                  </Link>
                ) : null}
              </div>

              <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-medium text-[#142B26]">
                    <Phone aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                    <span>Phone</span>
                  </span>
                  {profile.phoneVerifiedAt ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
                      <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Verified</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#F6D3A8] bg-[#FEF6EE] px-2 py-0.5 text-xs font-semibold text-[#8A4A00]">
                      <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Unverified</span>
                    </span>
                  )}
                </div>
                <p className="qc-tabular mt-1.5 text-xs text-[#3C5750]">
                  {profile.phone
                    ? profile.phoneVerifiedAt
                      ? `${profile.phone} · Verified ${formatUtcDateTime(profile.phoneVerifiedAt)}`
                      : `${profile.phone} · Pending 6-digit OTP verification`
                    : 'Save an E.164 phone number on the left before verifying.'}
                </p>
                <Link
                  href="/account/verify-phone"
                  className="mt-2.5 inline-flex min-h-[36px] items-center text-xs font-semibold text-[#075E46] hover:underline"
                >
                  {profile.phoneVerifiedAt ? 'Manage phone verification' : 'Verify phone via OTP'}
                </Link>
              </div>
            </div>
          </section>

          <section
            aria-labelledby="sign-in-methods-heading"
            className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
          >
            <h2 id="sign-in-methods-heading" className="text-lg font-semibold text-[#142B26]">
              Sign-in methods
            </h2>

            <div className="mt-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-2.5">
                <span className="font-medium text-[#142B26]">Password login</span>
                <span className="text-xs font-medium text-[#3C5750]">
                  {profile.hasPassword ? 'Configured' : 'Not set'}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3.5 py-2.5">
                <span className="font-medium text-[#142B26]">Google OAuth</span>
                <span className="text-xs font-medium text-[#3C5750]">
                  {profile.googleLinked ? 'Linked' : 'Not linked'}
                </span>
              </div>

              {!profile.googleLinked ? (
                googleEnabled ? (
                  <button
                    type="button"
                    onClick={() => void handleLinkGoogle()}
                    disabled={linkingGoogle}
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
                  >
                    {linkingGoogle ? 'Redirecting to Google...' : 'Link Google account'}
                  </button>
                ) : (
                  <p className="text-xs text-[#3C5750]">
                    Google account linking is available when Google OAuth credentials are
                    configured.
                  </p>
                )
              ) : null}
            </div>
          </section>

          {mode === 'courier' ? (
            <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
              <div className="flex items-start gap-2.5">
                <ShieldCheck
                  aria-hidden="true"
                  className="mt-0.5 h-5 w-5 shrink-0 text-[#075E46]"
                />
                <div className="space-y-1.5">
                  <h2 className="text-base font-semibold text-[#142B26]">
                    Dispatch availability readiness
                  </h2>
                  <p className="text-xs leading-5 text-[#3C5750]">
                    Interactive courier availability toggling activates in Stage 11 once live offer
                    dispatch is enabled. Currently:{' '}
                    <span className="font-semibold text-[#142B26]">
                      {profile.isAvailable ? 'Available' : 'Unavailable'}
                    </span>
                    .
                  </p>
                  <Link
                    href="/notifications"
                    className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-[#075E46] hover:underline"
                  >
                    <Bell aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>View courier notifications</span>
                  </Link>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
