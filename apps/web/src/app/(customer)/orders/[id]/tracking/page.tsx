import { notFound } from 'next/navigation';
import { OrderLiveTrackingView } from '@/components/orders/OrderLiveTrackingView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';
import { loadOrderTrackingPage } from '@/lib/server/tracking';

export const dynamic = 'force-dynamic';

interface OrderTrackingPageProps {
  params: Promise<{ id: string }>;
}

export default async function OrderTrackingPage({ params }: OrderTrackingPageProps) {
  const { id } = await params;

  const gate = await requireVerifiedPageSession({
    returnTo: `/orders/${encodeURIComponent(id)}/tracking`,
    allowedRoles: ['customer', 'delivery', 'admin'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Tracking access unavailable"
        message="Your account must be active and verified to view order delivery tracking."
        primaryHref="/orders"
        primaryLabel="Back to orders"
      />
    );
  }

  const result = await loadOrderTrackingPage(gate.session.userId, gate.session.role, id);

  if (result.kind === 'not_found') {
    notFound();
  }

  if (result.kind === 'error') {
    return (
      <div className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-6 text-sm text-[#7A1B14]">
        <h1 className="text-base font-semibold">Live tracking temporarily unavailable</h1>
        <p className="mt-1">{result.message}</p>
      </div>
    );
  }

  return <OrderLiveTrackingView initialTracking={result.tracking} viewerRole={gate.session.role} />;
}
