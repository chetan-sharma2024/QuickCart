import { AdminProductFormView } from '@/components/admin/AdminProductFormView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminProductFormData } from '@/lib/server/catalog-loaders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function AdminNewProductPage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/products/new',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const loaded = await loadAdminProductFormData(sessionResult.session.userId);
  if (loaded.kind !== 'ok') {
    return (
      <section className="space-y-3 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-2xl font-semibold text-[#142B26]">Add grocery product</h1>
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
    <AdminProductFormView
      mode="create"
      categories={loaded.categories}
      currency={loaded.display.currency}
      uploadPolicy={loaded.uploadPolicy}
    />
  );
}
