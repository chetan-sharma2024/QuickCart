'use client';

import { Package } from 'lucide-react';
import { useState } from 'react';

interface ProductMediaImageProps {
  src?: string | null;
  alt: string;
  sku?: string;
  sizeClassName?: string;
}

/**
 * 1:1 fixed-aspect product thumbnail/hero image with guaranteed zero-broken-image fallback.
 * External HTTPS Cloudinary URLs render directly with strict `no-referrer` policy.
 */
export function ProductMediaImage({
  src,
  alt,
  sku,
  sizeClassName = 'w-full',
}: ProductMediaImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const validSrc =
    typeof src === 'string' && src.startsWith('https://') && src !== failedSrc ? src : null;

  return (
    <div
      className={`relative aspect-square overflow-hidden rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] ${sizeClassName}`}
    >
      {validSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={validSrc}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(validSrc)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          role="img"
          aria-label={`${alt} image placeholder`}
          className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#EBF5F0] p-4 text-center text-[#075E46]"
        >
          <Package aria-hidden="true" className="h-8 w-8 opacity-80" />
          <span className="line-clamp-2 text-xs font-medium text-[#142B26]">{alt}</span>
        </div>
      )}
      {sku ? (
        <span className="qc-tabular absolute bottom-2 right-2 rounded-md border border-[#D8E4DE] bg-white/95 px-2 py-0.5 font-mono text-[10px] font-medium text-[#3C5750]">
          {sku}
        </span>
      ) : null}
    </div>
  );
}

interface UserAvatarImageProps {
  src?: string | null;
  name: string;
  size?: 'md' | 'lg';
}

function extractInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    return 'QC';
  }
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return `${first}${second}`.toUpperCase();
}

export function UserAvatarImage({ src, name, size = 'lg' }: UserAvatarImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const validSrc =
    typeof src === 'string' && src.startsWith('https://') && src !== failedSrc ? src : null;

  const dimensions = size === 'lg' ? 'h-20 w-20 text-xl' : 'h-12 w-12 text-sm';

  return (
    <div
      className={`relative shrink-0 overflow-hidden rounded-full border border-[#D8E4DE] bg-[#EBF5F0] ${dimensions}`}
    >
      {validSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={validSrc}
          alt={`${name} profile photo`}
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(validSrc)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          role="img"
          aria-label={`${name} avatar initials`}
          className="flex h-full w-full items-center justify-center font-semibold text-[#075E46]"
        >
          {extractInitials(name)}
        </div>
      )}
    </div>
  );
}
