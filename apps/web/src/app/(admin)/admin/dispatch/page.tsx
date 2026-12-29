import { AdminDispatchQueueSchema, type AdminDispatchQueue } from '@quickcart/contracts';
import { AdminDispatchView } from '@/components/admin/AdminDispatchView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminDispatchPage } from '@/lib/server/dispatch';
import { requireVerifiedPageSession } from '@/lib/server/session';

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

export default async function AdminDispatchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const gate = await requireVerifiedPageSession({
    returnTo: '/admin/dispatch',
    allowedRoles: ['admin'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Administrator access required"
        message="Only active store administrators can manage delivery dispatch and pre-pickup reassignments."
        primaryHref="/admin"
        primaryLabel="Back to admin"
      />
    );
  }

  const resolvedParams = await searchParams;
  const rawQueue = firstParam(resolvedParams['queue']);
  const parsedQueue = rawQueue ? AdminDispatchQueueSchema.safeParse(rawQueue) : null;
  const initialQueue: AdminDispatchQueue | undefined = parsedQueue?.success
    ? parsedQueue.data
    : undefined;
  const orderIdFilter = firstParam(resolvedParams['orderId']);

  const result = await loadAdminDispatchPage(gate.session.userId, {
    limit: '20',
    ...(initialQueue ? { queue: initialQueue } : {}),
    ...(orderIdFilter ? { orderId: orderIdFilter } : {}),
  });

  if (result.kind === 'error') {
    return (
      <div className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-6 text-sm text-[#7A1B14]">
        <h1 className="text-base font-semibold">Dispatch board unavailable</h1>
        <p className="mt-1">{result.message}</p>
      </div>
    );
  }

  return (
    <AdminDispatchView
      initialItems={result.items}
      initialMeta={result.meta}
      initialQueue={initialQueue}
      initialOrderIdFilter={orderIdFilter}
    />
  );
}
