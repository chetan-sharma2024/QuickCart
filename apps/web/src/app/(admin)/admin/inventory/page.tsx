import { AdminInventoryQuerySchema } from '@quickcart/contracts';
import { AdminInventoryView } from '@/components/admin/AdminInventoryView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminInventoryPageData } from '@/lib/server/catalog-loaders';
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

export default async function AdminInventoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/inventory',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const parsed = AdminInventoryQuerySchema.safeParse({
    ...(firstParam(params['q']) ? { q: firstParam(params['q']) } : {}),
    ...(firstParam(params['categoryId']) ? { categoryId: firstParam(params['categoryId']) } : {}),
    ...(firstParam(params['lowStockOnly'])
      ? { lowStockOnly: firstParam(params['lowStockOnly']) }
      : {}),
    ...(firstParam(params['cursor']) ? { cursor: firstParam(params['cursor']) } : {}),
  });

  const query = parsed.success ? parsed.data : { limit: 20 };
  const loaded = await loadAdminInventoryPageData(sessionResult.session.userId, query);

  if (loaded.kind !== 'ok') {
    return (
      <section className="space-y-3 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-2xl font-semibold text-[#142B26]">Stock levels</h1>
        <p
          role="alert"
          className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          {loaded.message}
        </p>
      </section>
    );
  }

  return (
    <AdminInventoryView
      initialItems={loaded.items}
      initialMeta={loaded.meta}
      categories={loaded.categories}
      initialQuery={{
        ...(query.q ? { q: query.q } : {}),
        ...(query.categoryId ? { categoryId: query.categoryId } : {}),
        ...(query.lowStockOnly !== undefined ? { lowStockOnly: query.lowStockOnly } : {}),
      }}
    />
  );
}
