import { VerifyPhoneView } from '@/components/identity/VerifyPhoneView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadOwnProfile } from '@/lib/server/profile-loaders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function VerifyPhonePage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/account/verify-phone',
    allowPendingActivation: true,
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const profile = await loadOwnProfile(sessionResult.session.userId);

  return <VerifyPhoneView initialProfile={profile} />;
}
