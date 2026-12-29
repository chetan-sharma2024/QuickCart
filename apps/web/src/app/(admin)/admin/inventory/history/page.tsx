import { InventoryHistoryQuerySchema } from '@quickcart/contracts';
import { AdminInventoryHistoryView } from '@/components/admin/AdminInventoryHistoryView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminInventoryHistoryPageData } from '@/lib/server/catalog-loaders';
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

export default async function AdminInventoryHistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/inventory/history',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const parsed = InventoryHistoryQuerySchema.safeParse({
    ...(firstParam(params['productId']) ? { productId: firstParam(params['productId']) } : {}),
    ...(firstParam(params['type']) ? { type: firstParam(params['type']) } : {}),
    ...(firstParam(params['from']) ? { from: firstParam(params['from']) } : {}),
    ...(firstParam(params['to']) ? { to: firstParam(params['to']) } : {}),
    ...(firstParam(params['cursor']) ? { cursor: firstParam(params['cursor']) } : {}),
  });

  const query = parsed.success ? parsed.data : { limit: 20 };
  const loaded = await loadAdminInventoryHistoryPageData(sessionResult.session.userId, query);

  if (loaded.kind !== 'ok') {
    return (
      <section className="space-y-3 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-2xl font-semibold text-[#142B26]">Inventory movement history</h1>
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
    <AdminInventoryHistoryView
      initialItems={loaded.items}
      initialMeta={loaded.meta}
      products={loaded.products}
      storeTimeZone={loaded.display.timeZone}
      initialQuery={{
        ...(query.productId ? { productId: query.productId } : {}),
        ...(query.type ? { type: query.type } : {}),
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
      }}
    />
  );
}
