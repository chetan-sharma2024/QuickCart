import { ArrowRight, CreditCard, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function AdminFinancePage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/finance',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-medium text-[#3C5750]">Finance Operations</p>
        <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
          Payments &amp; Refund Reconciliation
        </h1>
        <p className="text-sm text-[#3C5750]">
          Review Stripe and Cash on Delivery payment attempts or process failed full refund
          obligations with audited idempotency keys.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="flex flex-col justify-between space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
          <div className="space-y-2">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#EBF5F0] text-[#075E46]">
              <CreditCard aria-hidden="true" className="h-5 w-5" />
            </div>
            <h2 className="text-lg font-semibold text-[#142B26]">Payment Attempts Ledger (M12)</h2>
            <p className="text-sm text-[#3C5750]">
              Filter payment attempts by method, status, or date and queue Stripe reconciliation for
              delayed or ambiguous sessions.
            </p>
          </div>
          <div>
            <Link
              href="/admin/payments"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <span>Open payment attempts</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </div>
        </section>

        <section className="flex flex-col justify-between space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
          <div className="space-y-2">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#EBF5F0] text-[#075E46]">
              <RotateCcw aria-hidden="true" className="h-5 w-5" />
            </div>
            <h2 className="text-lg font-semibold text-[#142B26]">Full Refund Ledger (M13)</h2>
            <p className="text-sm text-[#3C5750]">
              Audit duplicate or late payment refunds and safely retry failed Stripe refunds with
              version-guarded operation keys.
            </p>
          </div>
          <div>
            <Link
              href="/admin/refunds"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
            >
              <span>Open refunds ledger</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
