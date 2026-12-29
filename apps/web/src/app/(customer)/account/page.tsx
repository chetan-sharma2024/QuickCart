import { ProfileAccountView } from '@/components/identity/ProfileAccountView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { getMediaUploadPolicy } from '@/lib/server/catalog-loaders';
import { loadOwnProfile } from '@/lib/server/profile-loaders';
import { isGoogleOAuthConfigured, requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

type SearchParamValue = string | string[] | undefined;

function firstParam(value: SearchParamValue): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/account',
    allowPendingActivation: true,
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const [resolvedParams, profile] = await Promise.all([
    searchParams,
    loadOwnProfile(sessionResult.session.userId),
  ]);

  const banner = firstParam(resolvedParams['banner']);

  return (
    <ProfileAccountView
      initialProfile={profile}
      googleEnabled={isGoogleOAuthConfigured()}
      uploadPolicy={getMediaUploadPolicy()}
      mode="account"
      {...(banner ? { banner } : {})}
    />
  );
}
