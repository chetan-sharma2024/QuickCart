'use client';

import dynamic from 'next/dynamic';
import type { LiveTrackingMapProps } from './LiveTrackingMapInner';

export type { LiveTrackingMapProps };

export const LiveTrackingMap = dynamic(() => import('./LiveTrackingMapInner'), {
  ssr: false,
  loading: () => (
    <div
      aria-busy="true"
      className="flex h-80 w-full items-center justify-center rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] text-sm font-medium text-[#3C5750] sm:h-96"
    >
      Loading live delivery map...
    </div>
  ),
});
