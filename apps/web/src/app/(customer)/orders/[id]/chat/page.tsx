import { notFound } from 'next/navigation';
import { CustomerOrderChatView } from '@/components/chat/CustomerOrderChatView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { loadCustomerOrderChatPageData } from '@/lib/server/chat';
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

interface OrderChatPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, SearchParamValue>>;
}

export default async function CustomerOrderChatPage({ params, searchParams }: OrderChatPageProps) {
  const { id } = await params;
  const resolvedSearchParams = await searchParams;
  const preferredAssignmentId = firstParam(resolvedSearchParams['assignmentId']);

  const gate = await requireVerifiedPageSession({
    returnTo: `/orders/${encodeURIComponent(id)}/chat`,
    allowedRoles: ['customer'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Chat access unavailable"
        message="Your account must be active and signed in as the customer who placed this order to access delivery chat."
        primaryHref="/orders"
        primaryLabel="Back to orders"
      />
    );
  }

  const result = await loadCustomerOrderChatPageData(
    gate.session.userId,
    id,
    preferredAssignmentId,
  );

  if (result.kind === 'not_found') {
    notFound();
  }

  if (result.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Chat access unavailable"
        message={result.message}
        primaryHref="/orders"
        primaryLabel="Back to orders"
      />
    );
  }

  if (result.kind === 'error') {
    return (
      <div className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-6 text-sm text-[#7A1B14]">
        <h1 className="text-base font-semibold">Delivery chat temporarily unavailable</h1>
        <p className="mt-1">{result.message}</p>
      </div>
    );
  }

  return (
    <CustomerOrderChatView
      orderId={result.orderId}
      orderNumber={result.orderNumber}
      orderStatus={result.orderStatus}
      initialThreads={result.threads}
      initialSelectedAssignmentId={result.selectedThread?.assignmentId ?? null}
      initialHistory={result.initialHistory}
    />
  );
}
