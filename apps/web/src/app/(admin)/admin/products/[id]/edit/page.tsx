import Link from 'next/link';
import { AdminProductFormView } from '@/components/admin/AdminProductFormView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminProductFormData } from '@/lib/server/catalog-loaders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function AdminEditProductPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const sessionResult = await requireVerifiedPageSession({
    returnTo: `/admin/products/${id}/edit`,
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const loaded = await loadAdminProductFormData(sessionResult.session.userId, id);
  if (loaded.kind !== 'ok' || !loaded.product) {
    return (
      <section className="space-y-4 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-2xl font-semibold text-[#142B26]">Edit grocery product</h1>
        <p
          role="alert"
          className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          {loaded.kind === 'ok' ? 'Product not found.' : loaded.message}
        </p>
        <Link
          href="/admin/products"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
        >
          Back to products
        </Link>
      </section>
    );
  }

  return (
    <AdminProductFormView
      mode="edit"
      initialProduct={loaded.product}
      categories={loaded.categories}
      currency={loaded.display.currency}
      uploadPolicy={loaded.uploadPolicy}
    />
  );
}
