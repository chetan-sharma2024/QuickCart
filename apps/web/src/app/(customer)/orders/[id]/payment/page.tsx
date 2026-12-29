import Link from 'next/link';
import { OrderPaymentView } from '@/components/orders/OrderPaymentView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadOrderPaymentPage } from '@/lib/server/payments';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

interface OrderPaymentPageProps {
  params: Promise<{ id: string }>;
}

export default async function CustomerOrderPaymentPage({ params }: OrderPaymentPageProps) {
  const { id } = await params;

  const sessionResult = await requireVerifiedPageSession({
    returnTo: `/orders/${encodeURIComponent(id)}/payment`,
    allowedRoles: ['customer'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const loaded = await loadOrderPaymentPage(sessionResult.session.userId, id);

  if (loaded.kind === 'not_found') {
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
        <h1 className="text-xl font-semibold text-[#142B26]">Order not found</h1>
        <p className="text-sm text-[#3C5750]">
          This order could not be found on your signed-in customer account.
        </p>
        <Link
          href="/orders"
          className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
        >
          Back to orders
        </Link>
      </div>
    );
  }

  if (loaded.kind === 'error') {
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <h1 className="text-xl font-semibold text-[#7A1B14]">Unable to load payment details</h1>
        <p className="text-sm text-[#3C5750]">{loaded.message}</p>
        <Link
          href={`/orders/${encodeURIComponent(id)}`}
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
        >
          Back to order receipt
        </Link>
      </div>
    );
  }

  return <OrderPaymentView initialState={loaded.paymentState} />;
}
