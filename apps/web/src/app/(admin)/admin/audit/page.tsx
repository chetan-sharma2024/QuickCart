import { AuditQuerySchema } from '@quickcart/contracts';
import { AdminAuditView, type AdminAuditFilterState } from '@/components/admin/AdminAuditView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminAuditPage } from '@/lib/server/audit-recovery';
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

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/audit',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const candidateQuery: Record<string, string | undefined> = {
    actorId: firstParam(params['actorId']),
    entityType: firstParam(params['entityType']),
    entityId: firstParam(params['entityId']),
    action: firstParam(params['action']),
    from: firstParam(params['from']),
    to: firstParam(params['to']),
    sort: firstParam(params['sort']),
    cursor: firstParam(params['cursor']),
  };

  const parsed = AuditQuerySchema.safeParse(
    Object.fromEntries(Object.entries(candidateQuery).filter(([, v]) => Boolean(v))),
  );

  const initialFilters: AdminAuditFilterState = {
    actorId: parsed.success ? (parsed.data.actorId ?? '') : '',
    entityType: parsed.success ? (parsed.data.entityType ?? '') : '',
    entityId: parsed.success ? (parsed.data.entityId ?? '') : '',
    action: parsed.success ? (parsed.data.action ?? '') : '',
    from: parsed.success ? (parsed.data.from ?? '') : '',
    to: parsed.success ? (parsed.data.to ?? '') : '',
    sort: parsed.success ? parsed.data.sort : 'newest',
  };

  const loaded = await loadAdminAuditPage(sessionResult.session.userId, candidateQuery);

  return (
    <AdminAuditView
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFilters={initialFilters}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
