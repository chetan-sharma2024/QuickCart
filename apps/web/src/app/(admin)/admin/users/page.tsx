import { AdminUsersListQuerySchema } from '@quickcart/contracts';
import { AdminUsersView } from '@/components/admin/AdminUsersView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminUsersPage } from '@/lib/server/profile-loaders';
import { requireVerifiedPageSession } from '@/lib/server/session';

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

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const result = await requireVerifiedPageSession({
    returnTo: '/admin/users',
    allowedRoles: ['admin'],
  });

  if (result.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const parsed = AdminUsersListQuerySchema.safeParse({
    ...(firstParam(params['q']) ? { q: firstParam(params['q']) } : {}),
    ...(firstParam(params['role']) ? { role: firstParam(params['role']) } : {}),
    ...(firstParam(params['status']) ? { status: firstParam(params['status']) } : {}),
    ...(firstParam(params['cursor']) ? { cursor: firstParam(params['cursor']) } : {}),
  });

  const query = parsed.success ? parsed.data : { limit: 20 };
  const initialPage = await loadAdminUsersPage(result.session.userId, query);

  return (
    <AdminUsersView
      initialItems={initialPage.items}
      initialMeta={initialPage.meta}
      initialQuery={{
        ...(query.q ? { q: query.q } : {}),
        ...(query.role ? { role: query.role } : {}),
        ...(query.status ? { status: query.status } : {}),
      }}
      currentAdminId={result.session.userId}
    />
  );
}
