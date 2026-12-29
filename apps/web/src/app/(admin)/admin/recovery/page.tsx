import { RecoveryQueueQuerySchema } from '@quickcart/contracts';
import {
  AdminRecoveryView,
  type AdminRecoveryFilterState,
} from '@/components/admin/AdminRecoveryView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminRecoveryPage } from '@/lib/server/audit-recovery';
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

export default async function AdminRecoveryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/recovery',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const candidateQuery: Record<string, string | undefined> = {
    kind: firstParam(params['kind']),
    status: firstParam(params['status']),
    from: firstParam(params['from']),
    to: firstParam(params['to']),
    cursor: firstParam(params['cursor']),
  };

  const parsed = RecoveryQueueQuerySchema.safeParse(
    Object.fromEntries(Object.entries(candidateQuery).filter(([, v]) => Boolean(v))),
  );

  const initialFilters: AdminRecoveryFilterState = {
    kind: parsed.success ? parsed.data.kind : 'all',
    status: parsed.success ? parsed.data.status : 'all',
    from: parsed.success ? (parsed.data.from ?? '') : '',
    to: parsed.success ? (parsed.data.to ?? '') : '',
  };

  const loaded = await loadAdminRecoveryPage(sessionResult.session.userId, candidateQuery);

  return (
    <AdminRecoveryView
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFilters={initialFilters}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
