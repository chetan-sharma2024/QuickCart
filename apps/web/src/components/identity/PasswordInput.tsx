'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useState, type Ref } from 'react';

interface PasswordInputProps {
  id: string;
  name: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
  autoComplete?: string;
  placeholder?: string;
  helperText?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

export function PasswordInput({
  id,
  name,
  label,
  value,
  onChange,
  autoComplete = 'current-password',
  placeholder,
  helperText,
  error,
  required = false,
  disabled = false,
  inputRef,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  const helperId = helperText ? `${id}-helper` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [helperId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium text-[#142B26]">
          {label}
          {required ? (
            <>
              {' '}
              <span className="ml-0.5 text-xs font-medium text-[#B42318]">(Required)</span>
            </>
          ) : null}
        </label>
      </div>

      <div className="relative">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`min-h-[44px] w-full rounded-lg border bg-white pl-3.5 pr-12 text-sm text-[#142B26] placeholder:text-[#667D77] disabled:cursor-not-allowed disabled:bg-[#F7FAF8] ${
            error
              ? 'border-[#B42318] focus:border-[#B42318]'
              : 'border-[#D8E4DE] focus:border-[#075E46]'
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-pressed={visible}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          className="absolute right-1 top-1/2 inline-flex h-9 min-w-[40px] -translate-y-1/2 items-center justify-center rounded-md px-2 text-xs font-medium text-[#3C5750] hover:bg-[#F7FAF8] hover:text-[#142B26] disabled:opacity-50"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="h-4 w-4" />
          ) : (
            <Eye aria-hidden="true" className="h-4 w-4" />
          )}
        </button>
      </div>

      {helperText ? (
        <p id={helperId} className="text-xs leading-5 text-[#3C5750]">
          {helperText}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs font-medium text-[#B42318]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
