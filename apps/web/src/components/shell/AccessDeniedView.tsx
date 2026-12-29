import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';

interface AccessDeniedViewProps {
  title?: string;
  message?: string;
  primaryHref?: string;
  primaryLabel?: string;
}

export function AccessDeniedView({
  title = 'Access unavailable',
  message = 'Your current account does not have permission to view this area.',
  primaryHref = '/',
  primaryLabel = 'Return to storefront',
}: AccessDeniedViewProps) {
  return (
    <section className="mx-auto max-w-lg rounded-xl border border-[#D8E4DE] bg-white p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] text-[#B42318]">
          <ShieldAlert aria-hidden="true" className="h-5 w-5" />
        </span>
        <div className="space-y-2">
          <h1 className="text-xl font-semibold text-[#142B26]">{title}</h1>
          <p className="text-sm leading-6 text-[#3C5750]">{message}</p>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link
          href={primaryHref}
          className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
        >
          {primaryLabel}
        </Link>
        <Link
          href="/account"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          Go to account
        </Link>
      </div>
    </section>
  );
}
