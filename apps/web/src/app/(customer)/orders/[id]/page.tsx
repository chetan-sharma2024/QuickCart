import Link from 'next/link';
import { OrderReceiptView } from '@/components/orders/OrderReceiptView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadCustomerOrderDetailPage } from '@/lib/server/orders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

interface OrderDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function CustomerOrderDetailPage({
  params,
  searchParams,
}: OrderDetailPageProps) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const justPlaced = resolvedSearchParams['placed'] === '1';

  const sessionResult = await requireVerifiedPageSession({
    returnTo: `/orders/${encodeURIComponent(id)}`,
    allowedRoles: ['customer'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const result = await loadCustomerOrderDetailPage(sessionResult.session.userId, id);

  if (result.kind === 'not_found') {
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
        <h1 className="text-xl font-semibold text-[#142B26]">Order not found</h1>
        <p className="text-sm text-[#3C5750]">
          This order does not exist or is not accessible from your signed-in customer account.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/orders"
            className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            Back to your orders
          </Link>
          <Link
            href="/products"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
          >
            Browse groceries
          </Link>
        </div>
      </div>
    );
  }

  if (result.kind === 'error') {
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-xl font-semibold text-[#7A1B14]">Unable to load order receipt</h1>
        <p className="text-sm text-[#3C5750]">{result.message}</p>
        <Link
          href="/orders"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
        >
          Back to your orders
        </Link>
      </div>
    );
  }

  return <OrderReceiptView initialOrder={result.order} justPlaced={justPlaced} />;
}
