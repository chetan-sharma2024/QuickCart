'use client';

import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { clearNotice } from '@/store/cart-slice';
import { selectCartNotice, useAppDispatch, useAppSelector } from '@/store/hooks';

export function CartNoticeBanner() {
  const dispatch = useAppDispatch();
  const notice = useAppSelector(selectCartNotice);

  if (!notice) {
    return null;
  }

  const toneClasses =
    notice.kind === 'error'
      ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
      : notice.kind === 'warning'
        ? 'border-[#F6D3A8] bg-[#FEF6EE] text-[#7C4100]'
        : 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]';

  const Icon =
    notice.kind === 'error' || notice.kind === 'warning'
      ? AlertTriangle
      : notice.kind === 'info'
        ? CheckCircle2
        : Info;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${toneClasses}`}
    >
      <div className="flex items-center gap-2">
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span>{notice.message}</span>
      </div>
      <button
        type="button"
        onClick={() => dispatch(clearNotice())}
        aria-label="Dismiss cart notice"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md hover:bg-black/5"
      >
        <X aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
}
