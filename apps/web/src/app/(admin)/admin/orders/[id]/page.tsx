import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdminOrderDetailView } from '@/components/admin/AdminOrderDetailView';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadAdminOrderDetailPage } from '@/lib/server/orders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const sessionResult = await requireVerifiedPageSession({
    returnTo: `/admin/orders/${encodeURIComponent(id)}`,
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const loaded = await loadAdminOrderDetailPage(sessionResult.session.userId, id);

  if (loaded.kind === 'not_found') {
    notFound();
  }

  if (loaded.kind === 'error') {
    return (
      <div className="space-y-4">
        <FormErrorSummary title="Unable to load order detail" message={loaded.message} />
        <Link
          href="/admin/orders"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          Back to order management queue
        </Link>
      </div>
    );
  }

  return <AdminOrderDetailView initialBundle={loaded.bundle} />;
}
