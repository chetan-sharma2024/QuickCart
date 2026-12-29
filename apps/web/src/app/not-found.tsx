import Link from 'next/link';
import { StorefrontShell } from '@/components/shell/StorefrontShell';

export default function GlobalNotFound() {
  return (
    <StorefrontShell>
      <div className="mx-auto max-w-lg rounded-xl border border-[#D8E4DE] bg-white p-6 text-center sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#075E46]">
          404 · Unavailable
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-[#142B26]">Page unavailable</h1>
        <p className="mt-2 text-sm text-[#3C5750]">
          The requested QuickCart page does not exist or is not accessible.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            Return to storefront
          </Link>
        </div>
      </div>
    </StorefrontShell>
  );
}
