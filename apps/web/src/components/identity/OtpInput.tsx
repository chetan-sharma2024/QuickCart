'use client';

import type { ClipboardEvent, Ref } from 'react';

interface OtpInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  helperText?: string;
  error?: string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * 6-digit numeric OTP input preserving leading zeros ("004219"), SMS autofill, and paste.
 */
export function OtpInput({
  id,
  label,
  value,
  onChange,
  helperText = 'Enter the 6-digit code sent to your phone. Leading zeros are preserved.',
  error,
  disabled = false,
  inputRef,
}: OtpInputProps) {
  const helperId = `${id}-helper`;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [helperId, errorId].filter(Boolean).join(' ') || undefined;

  const sanitizeDigits = (raw: string): string => raw.replace(/\D/g, '').slice(0, 6);

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    const pasted = event.clipboardData.getData('text');
    const digits = sanitizeDigits(pasted);
    if (digits.length > 0) {
      event.preventDefault();
      onChange(digits);
    }
  };

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-medium text-[#142B26]">
        {label}
        <span className="ml-1 text-xs font-medium text-[#B42318]">(Required)</span>
      </label>

      <input
        ref={inputRef}
        id={id}
        name="otpCode"
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        value={value}
        onChange={(event) => onChange(sanitizeDigits(event.target.value))}
        onPaste={handlePaste}
        disabled={disabled}
        placeholder="000000"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={`qc-tabular min-h-[48px] w-full max-w-[260px] rounded-lg border bg-white px-4 font-mono text-xl font-semibold tracking-[0.35em] text-[#142B26] placeholder:text-[#98ABA5] disabled:cursor-not-allowed disabled:bg-[#F7FAF8] ${
          error
            ? 'border-[#B42318] focus:border-[#B42318]'
            : 'border-[#D8E4DE] focus:border-[#075E46]'
        }`}
      />

      <p id={helperId} className="text-xs leading-5 text-[#3C5750]">
        {helperText}
      </p>
      {error ? (
        <p id={errorId} className="text-xs font-medium text-[#B42318]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
