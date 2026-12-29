import {
  OrdersHistoryView,
  type OrdersHistoryFilters,
} from '@/components/orders/OrdersHistoryView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadCustomerOrdersPage } from '@/lib/server/orders';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

interface OrdersPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim();
  }
  return '';
}

export default async function OrdersListPage({ searchParams }: OrdersPageProps) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/orders',
    allowedRoles: ['customer'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const resolvedParams = await searchParams;
  const initialFilters: OrdersHistoryFilters = {
    orderStatus: firstParam(resolvedParams['orderStatus']),
    paymentStatus: firstParam(resolvedParams['paymentStatus']),
    from: firstParam(resolvedParams['from']),
    to: firstParam(resolvedParams['to']),
  };

  const initialResult = await loadCustomerOrdersPage(sessionResult.session.userId, {
    ...(initialFilters.orderStatus ? { orderStatus: initialFilters.orderStatus } : {}),
    ...(initialFilters.paymentStatus ? { paymentStatus: initialFilters.paymentStatus } : {}),
    ...(initialFilters.from ? { from: initialFilters.from } : {}),
    ...(initialFilters.to ? { to: initialFilters.to } : {}),
  });

  return <OrdersHistoryView initialResult={initialResult} initialFilters={initialFilters} />;
}
