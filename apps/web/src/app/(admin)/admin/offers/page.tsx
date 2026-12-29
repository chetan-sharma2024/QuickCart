import { AdminOffersView } from '@/components/admin/AdminOffersView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminOffersPageData } from '@/lib/server/offers-loaders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function AdminOffersPage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/offers',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const data = await loadAdminOffersPageData(sessionResult.session.userId);

  return (
    <AdminOffersView
      initialCoupons={data.coupons}
      initialCampaigns={data.campaigns}
      initialProducts={data.products}
      currency={data.currency}
    />
  );
}
