'use client';

import { AlertCircle } from 'lucide-react';
import type { ApiErrorDetail } from '@quickcart/contracts';

interface FormErrorSummaryProps {
  title?: string;
  message: string;
  details?: ApiErrorDetail[];
  correlationId?: string;
  fieldIdMap?: Record<string, string>;
}

export function FormErrorSummary({
  title = 'Please review the following',
  message,
  details,
  correlationId,
  fieldIdMap,
}: FormErrorSummaryProps) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] px-4 py-3.5 text-sm text-[#7A1B14]"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-semibold text-[#7A1B14]">{title}</p>
          <p className="leading-5">{message}</p>
          {details && details.length > 0 ? (
            <ul className="list-disc space-y-1 pl-4 text-xs">
              {details.map((detail, idx) => {
                const targetId = detail.field ? fieldIdMap?.[detail.field] : undefined;
                return (
                  <li key={`${detail.field ?? 'form'}-${idx}`}>
                    {targetId ? (
                      <a href={`#${targetId}`} className="font-medium underline hover:no-underline">
                        {detail.message}
                      </a>
                    ) : (
                      <span>{detail.message}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {correlationId ? (
            <p className="qc-tabular text-xs text-[#912018]">
              Reference ID: <span className="font-mono">{correlationId}</span>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
