import { AdminFailureResolutionView } from '@/components/admin/AdminFailureResolutionView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';
import { loadAdminFailureDispatchPage } from '@/lib/server/tracking';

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

export default async function AdminDispatchFailuresPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const gate = await requireVerifiedPageSession({
    returnTo: '/admin/dispatch/failures',
    allowedRoles: ['admin'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Administrator access required"
        message="Only active store administrators can reconcile failed delivery custody."
        primaryHref="/admin"
        primaryLabel="Back to admin"
      />
    );
  }

  const resolvedParams = await searchParams;
  const orderIdFilter = firstParam(resolvedParams['orderId']);

  const result = await loadAdminFailureDispatchPage(gate.session.userId, {
    limit: '20',
    ...(orderIdFilter ? { orderId: orderIdFilter } : {}),
  });

  if (result.kind === 'error') {
    return (
      <div className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-6 text-sm text-[#7A1B14]">
        <h1 className="text-base font-semibold">Failed custody queue unavailable</h1>
        <p className="mt-1">{result.message}</p>
      </div>
    );
  }

  return (
    <AdminFailureResolutionView
      initialItems={result.items}
      initialMeta={result.meta}
      initialOrderIdFilter={orderIdFilter}
    />
  );
}
