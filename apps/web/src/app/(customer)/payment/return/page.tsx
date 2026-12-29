import { ObjectIdSchema } from '@quickcart/contracts';
import { PaymentReturnView } from '@/components/orders/PaymentReturnView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadOrderPaymentPage } from '@/lib/server/payments';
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

export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const params = await searchParams;
  const rawOrderId = firstParam(params['orderId']);
  const cancelledFlag = firstParam(params['cancelled']) === '1';

  const returnSearch = new URLSearchParams();
  if (rawOrderId) {
    returnSearch.set('orderId', rawOrderId);
  }
  if (cancelledFlag) {
    returnSearch.set('cancelled', '1');
  }
  const returnTo = returnSearch.toString()
    ? `/payment/return?${returnSearch.toString()}`
    : '/payment/return';

  const sessionResult = await requireVerifiedPageSession({
    returnTo,
    allowedRoles: ['customer'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    return <PaymentReturnView orderId={null} initialState={null} cancelledFlag={cancelledFlag} />;
  }

  const loaded = await loadOrderPaymentPage(sessionResult.session.userId, parsedOrderId.data);

  if (loaded.kind === 'not_found') {
    return (
      <PaymentReturnView
        orderId={parsedOrderId.data}
        initialState={null}
        initialErrorMessage="This order was not found on your signed-in customer account."
        cancelledFlag={cancelledFlag}
      />
    );
  }

  if (loaded.kind === 'error') {
    return (
      <PaymentReturnView
        orderId={parsedOrderId.data}
        initialState={null}
        initialErrorMessage={loaded.message}
        cancelledFlag={cancelledFlag}
      />
    );
  }

  return (
    <PaymentReturnView
      orderId={parsedOrderId.data}
      initialState={loaded.paymentState}
      cancelledFlag={cancelledFlag}
    />
  );
}
