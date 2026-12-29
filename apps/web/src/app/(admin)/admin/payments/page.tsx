import { AdminPaymentsQuerySchema } from '@quickcart/contracts';
import {
  AdminPaymentsView,
  type AdminPaymentsFilterState,
} from '@/components/admin/AdminPaymentsView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminPaymentsPage } from '@/lib/server/payments';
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

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/payments',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const candidateQuery: Record<string, string | undefined> = {
    method: firstParam(params['method']),
    status: firstParam(params['status']),
    orderId: firstParam(params['orderId']),
    from: firstParam(params['from']),
    to: firstParam(params['to']),
    cursor: firstParam(params['cursor']),
  };

  const parsed = AdminPaymentsQuerySchema.safeParse(
    Object.fromEntries(Object.entries(candidateQuery).filter(([, v]) => Boolean(v))),
  );

  const initialFilters: AdminPaymentsFilterState = {
    method: parsed.success ? (parsed.data.method ?? '') : '',
    status: parsed.success ? (parsed.data.status ?? '') : '',
    orderId: parsed.success ? (parsed.data.orderId ?? '') : '',
    from: parsed.success ? (parsed.data.from ?? '') : '',
    to: parsed.success ? (parsed.data.to ?? '') : '',
  };

  const loaded = await loadAdminPaymentsPage(sessionResult.session.userId, candidateQuery);

  return (
    <AdminPaymentsView
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFilters={initialFilters}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
