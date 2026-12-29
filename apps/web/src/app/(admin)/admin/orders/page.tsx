import { AdminOrdersQuerySchema } from '@quickcart/contracts';
import { AdminOrdersView, type AdminOrdersFilterState } from '@/components/admin/AdminOrdersView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminOrdersPage } from '@/lib/server/orders';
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

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/orders',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const candidateQuery: Record<string, string | undefined> = {
    q: firstParam(params['q']),
    customerId: firstParam(params['customerId']),
    courierId: firstParam(params['courierId']),
    orderStatus: firstParam(params['orderStatus']),
    paymentStatus: firstParam(params['paymentStatus']),
    from: firstParam(params['from']),
    to: firstParam(params['to']),
    cursor: firstParam(params['cursor']),
  };

  const parsed = AdminOrdersQuerySchema.safeParse(
    Object.fromEntries(Object.entries(candidateQuery).filter(([, v]) => Boolean(v))),
  );

  const initialFilters: AdminOrdersFilterState = {
    q: parsed.success ? (parsed.data.q ?? '') : '',
    customerId: parsed.success ? (parsed.data.customerId ?? '') : '',
    courierId: parsed.success ? (parsed.data.courierId ?? '') : '',
    orderStatus: parsed.success ? (parsed.data.orderStatus ?? '') : '',
    paymentStatus: parsed.success ? (parsed.data.paymentStatus ?? '') : '',
    from: parsed.success ? (parsed.data.from ?? '') : '',
    to: parsed.success ? (parsed.data.to ?? '') : '',
  };

  const loaded = await loadAdminOrdersPage(sessionResult.session.userId, candidateQuery);

  return (
    <AdminOrdersView
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFilters={initialFilters}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
