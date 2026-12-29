'use client';

import { AlertTriangle, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  entityLabel: string;
  consequence: string;
  confirmLabel: string;
  destructive?: boolean;
  requireReason?: boolean;
  showReasonField?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  pending?: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

export function ConfirmActionDialog(props: ConfirmActionDialogProps) {
  if (!props.open) {
    return null;
  }
  return <ConfirmActionDialogContent {...props} />;
}

function ConfirmActionDialogContent({
  title,
  entityLabel,
  consequence,
  confirmLabel,
  destructive = false,
  requireReason = false,
  showReasonField = false,
  reasonLabel = 'Reason for audit log',
  reasonPlaceholder = 'Enter operational reason (min 3 characters)',
  pending = false,
  errorMessage,
  onCancel,
  onConfirm,
}: ConfirmActionDialogProps) {
  const hasReasonField = requireReason || showReasonField;
  const titleId = useId();
  const descId = useId();
  const reasonId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [reason, setReason] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const frame = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container) {
        return;
      }
      const firstFocusable = container.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), button:not([disabled])',
      );
      firstFocusable?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !pending) {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]',
          ),
        );
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) {
          return;
        }
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [pending, onCancel]);

  const handleConfirm = async (): Promise<void> => {
    const trimmed = reason.trim();
    if (requireReason && trimmed.length < 3) {
      setLocalError('Please enter a reason of at least 3 characters.');
      return;
    }
    setLocalError(null);
    await onConfirm(trimmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-[#142B26]/50 backdrop-blur-xs"
        onClick={() => {
          if (!pending) {
            onCancel();
          }
        }}
      />

      <div
        ref={dialogRef}
        className="relative z-10 w-full max-w-md rounded-2xl border border-[#D8E4DE] bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                destructive
                  ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#B42318]'
                  : 'border-[#D8E4DE] bg-[#EBF5F0] text-[#075E46]'
              }`}
            >
              <AlertTriangle aria-hidden="true" className="h-5 w-5" />
            </span>
            <div>
              <h2 id={titleId} className="text-lg font-semibold text-[#142B26]">
                {title}
              </h2>
              <p className="mt-0.5 text-sm font-medium text-[#3C5750]">{entityLabel}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            aria-label="Close confirmation dialog"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:bg-[#F7FAF8] hover:text-[#142B26] disabled:opacity-50"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <p id={descId} className="mt-4 text-sm leading-6 text-[#3C5750]">
          {consequence}
        </p>

        {hasReasonField ? (
          <div className="mt-4 space-y-1.5">
            <label htmlFor={reasonId} className="block text-sm font-medium text-[#142B26]">
              {reasonLabel}{' '}
              {requireReason ? (
                <span className="text-xs text-[#B42318]">(Required)</span>
              ) : (
                <span className="text-xs text-[#3C5750]">(Optional)</span>
              )}
            </label>
            <textarea
              id={reasonId}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={reasonPlaceholder}
              disabled={pending}
              maxLength={300}
              className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
            />
          </div>
        ) : null}

        {localError || errorMessage ? (
          <p role="alert" className="mt-3 text-xs font-medium text-[#B42318]">
            {localError ?? errorMessage}
          </p>
        ) : null}

        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={pending}
            className={`inline-flex min-h-[44px] items-center rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-60 ${
              destructive ? 'bg-[#B42318] hover:bg-[#912018]' : 'bg-[#075E46] hover:bg-[#054936]'
            }`}
          >
            {pending ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
