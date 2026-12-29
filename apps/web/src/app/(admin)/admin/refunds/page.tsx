import { AdminRefundsQuerySchema } from '@quickcart/contracts';
import {
  AdminRefundsView,
  type AdminRefundsFilterState,
} from '@/components/admin/AdminRefundsView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminRefundsPage } from '@/lib/server/payments';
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

export default async function AdminRefundsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/refunds',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const candidateQuery: Record<string, string | undefined> = {
    status: firstParam(params['status']),
    reasonType: firstParam(params['reasonType']),
    orderId: firstParam(params['orderId']),
    from: firstParam(params['from']),
    to: firstParam(params['to']),
    cursor: firstParam(params['cursor']),
  };

  const parsed = AdminRefundsQuerySchema.safeParse(
    Object.fromEntries(Object.entries(candidateQuery).filter(([, v]) => Boolean(v))),
  );

  const initialFilters: AdminRefundsFilterState = {
    status: parsed.success ? (parsed.data.status ?? '') : '',
    reasonType: parsed.success ? (parsed.data.reasonType ?? '') : '',
    orderId: parsed.success ? (parsed.data.orderId ?? '') : '',
    from: parsed.success ? (parsed.data.from ?? '') : '',
    to: parsed.success ? (parsed.data.to ?? '') : '',
  };

  const loaded = await loadAdminRefundsPage(sessionResult.session.userId, candidateQuery);

  return (
    <AdminRefundsView
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFilters={initialFilters}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
