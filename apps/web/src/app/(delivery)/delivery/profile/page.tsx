import Link from 'next/link';
import { CourierAvailabilityToggle } from '@/components/delivery/CourierAvailabilityToggle';
import { ProfileAccountView } from '@/components/identity/ProfileAccountView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { getMediaUploadPolicy } from '@/lib/server/catalog-loaders';
import { loadCourierWorkspaceData } from '@/lib/server/dispatch';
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

export default async function DeliveryProfilePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/delivery/profile',
    allowedRoles: ['delivery'],
    allowPendingActivation: true,
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const [resolvedParams, profile, workspace] = await Promise.all([
    searchParams,
    loadOwnProfile(sessionResult.session.userId),
    sessionResult.session.status === 'Active'
      ? loadCourierWorkspaceData(sessionResult.session.userId, { offerLimit: 1 })
      : Promise.resolve(null),
  ]);

  const banner = firstParam(resolvedParams['banner']);

  return (
    <div className="space-y-6">
      {workspace && workspace.kind === 'ok' ? (
        <div className="space-y-3">
          <CourierAvailabilityToggle initialAvailability={workspace.availability} />
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[#075E46]">
            <Link href="/delivery/assignments" className="hover:underline">
              Open Offer Queue →
            </Link>
            <Link href="/delivery/active" className="hover:underline">
              Active Trip View →
            </Link>
          </div>
        </div>
      ) : null}

      <ProfileAccountView
        initialProfile={profile}
        googleEnabled={isGoogleOAuthConfigured()}
        uploadPolicy={getMediaUploadPolicy()}
        mode="courier"
        {...(banner ? { banner } : {})}
      />
    </div>
  );
}
