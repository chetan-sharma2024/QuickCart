import type { ReactNode } from 'react';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { CourierShell } from '@/components/shell/CourierShell';
import { StorefrontShell } from '@/components/shell/StorefrontShell';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function DeliveryLayout({ children }: { children: ReactNode }) {
  const result = await requireVerifiedPageSession({
    returnTo: '/delivery',
    allowedRoles: ['delivery'],
    allowPendingActivation: true,
  });

  if (result.kind === 'forbidden') {
    return (
      <StorefrontShell>
        <AccessDeniedView
          title="Delivery Partner access required"
          message="Your signed-in account does not have Delivery Partner permissions."
          primaryHref="/"
          primaryLabel="Return to storefront"
        />
      </StorefrontShell>
    );
  }

  return <CourierShell sessionUser={result.session}>{children}</CourierShell>;
}
