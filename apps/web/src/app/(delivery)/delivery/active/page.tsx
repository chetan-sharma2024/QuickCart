import { CourierActiveTripView } from '@/components/delivery/CourierActiveTripView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadCourierWorkspaceData } from '@/lib/server/dispatch';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function DeliveryActiveTripPage() {
  const gate = await requireVerifiedPageSession({
    returnTo: '/delivery/active',
    allowedRoles: ['delivery'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Complete phone verification to manage active trips"
        message="Finish 6-digit SMS verification before managing courier pickups and handovers."
        primaryHref="/account/verify-phone"
        primaryLabel="Verify phone number"
      />
    );
  }

  const workspace = await loadCourierWorkspaceData(gate.session.userId, { offerLimit: 5 });

  if (workspace.kind === 'error') {
    return (
      <div className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-6 text-sm text-[#7A1B14]">
        <h1 className="text-base font-semibold">Active trip unavailable</h1>
        <p className="mt-1">{workspace.message}</p>
      </div>
    );
  }

  return (
    <CourierActiveTripView
      initialActiveOrder={workspace.activeOrder}
      gpsPolicy={workspace.gpsPolicy}
    />
  );
}
