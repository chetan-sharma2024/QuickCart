'use client';

import Link from 'next/link';

interface GlobalErrorProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-[#F7FAF8] px-4 py-12 text-[#142B26]">
      <div className="w-full max-w-md rounded-xl border border-[#D8E4DE] bg-white p-6 text-center sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#B42318]">Recovery</p>
        <h1 className="mt-2 text-2xl font-semibold text-[#142B26]">Something went wrong</h1>
        <p className="mt-2 text-sm text-[#3C5750]">
          We encountered an unexpected error loading this view.
          {error.digest ? ` Reference: ${error.digest}` : ''}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            Try again
          </button>
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Storefront home
          </Link>
        </div>
      </div>
    </div>
  );
}
