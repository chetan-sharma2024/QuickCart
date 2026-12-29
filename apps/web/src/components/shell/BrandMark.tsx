import Link from 'next/link';

interface BrandMarkProps {
  href?: string;
  inverted?: boolean;
  subtitle?: string;
}

export function BrandMark({ href = '/', inverted = false, subtitle }: BrandMarkProps) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-[44px] items-center gap-2.5 rounded-lg px-1.5 py-1 focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <span
        aria-hidden="true"
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
          inverted
            ? 'border-white/25 bg-white/15 text-white'
            : 'border-[#075E46] bg-[#075E46] text-white'
        }`}
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none">
          <path
            d="M4.5 5.5H7L9.3 15.1C9.5 15.9 10.2 16.5 11 16.5H18.2C19 16.5 19.7 15.9 19.9 15.1L21 9.8H11.5"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.2 4.5L12.6 9H15.8L13.8 12.8"
            stroke="#A7F3D0"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="10.8" cy="19.5" r="1.4" fill="currentColor" />
          <circle cx="17.8" cy="19.5" r="1.4" fill="currentColor" />
        </svg>
      </span>
      <span className="flex flex-col leading-tight">
        <span
          className={`text-lg font-semibold tracking-tight ${
            inverted ? 'text-white' : 'text-[#142B26]'
          }`}
        >
          QuickCart
        </span>
        {subtitle ? (
          <span className={`text-xs font-medium ${inverted ? 'text-[#D8E4DE]' : 'text-[#3C5750]'}`}>
            {subtitle}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
