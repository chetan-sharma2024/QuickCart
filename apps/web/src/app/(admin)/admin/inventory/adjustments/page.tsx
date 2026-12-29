import { ObjectIdSchema } from '@quickcart/contracts';
import { AdminInventoryAdjustmentsView } from '@/components/admin/AdminInventoryAdjustmentsView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminInventoryAdjustmentFormData } from '@/lib/server/catalog-loaders';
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

export default async function AdminInventoryAdjustmentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/inventory/adjustments',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const params = await searchParams;
  const rawProductId = firstParam(params['productId']);
  const validProductId =
    rawProductId && ObjectIdSchema.safeParse(rawProductId).success ? rawProductId : undefined;

  const loaded = await loadAdminInventoryAdjustmentFormData(
    sessionResult.session.userId,
    validProductId,
  );

  if (loaded.kind !== 'ok') {
    return (
      <section className="space-y-3 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-2xl font-semibold text-[#142B26]">Adjust on-hand inventory</h1>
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
    <AdminInventoryAdjustmentsView
      initialProducts={loaded.products}
      initialSelectedProduct={loaded.selectedProduct}
    />
  );
}
