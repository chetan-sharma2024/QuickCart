import type { ReactNode } from 'react';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { StorefrontShell } from '@/components/shell/StorefrontShell';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function CustomerLayout({ children }: { children: ReactNode }) {
  const result = await requireVerifiedPageSession({
    returnTo: '/',
    allowPendingActivation: true,
  });

  if (result.kind === 'forbidden') {
    return (
      <StorefrontShell>
        <AccessDeniedView
          title="Account access unavailable"
          message="Your current account state does not permit access to this page."
        />
      </StorefrontShell>
    );
  }

  return <StorefrontShell sessionUser={result.session}>{children}</StorefrontShell>;
}
