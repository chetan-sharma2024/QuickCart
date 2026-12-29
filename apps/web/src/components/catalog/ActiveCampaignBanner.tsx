'use client';

import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ActiveGlobalCampaignPublicDto } from '@quickcart/contracts';
import { apiFetch } from '@/lib/client/api';

interface ActiveCampaignBannerProps {
  initialCampaign?: ActiveGlobalCampaignPublicDto | null;
}

export function ActiveCampaignBanner({ initialCampaign }: ActiveCampaignBannerProps) {
  const [fetchedCampaign, setFetchedCampaign] = useState<ActiveGlobalCampaignPublicDto | null>(
    null,
  );

  useEffect(() => {
    if (initialCampaign !== undefined) {
      return;
    }
    let cancelled = false;
    apiFetch<ActiveGlobalCampaignPublicDto | null>('/api/offers/active')
      .then((res) => {
        if (!cancelled) {
          setFetchedCampaign(res.data ?? null);
        }
      })
      .catch(() => {
        // Non-blocking decorative banner
      });
    return () => {
      cancelled = true;
    };
  }, [initialCampaign]);

  const campaign = initialCampaign !== undefined ? initialCampaign : fetchedCampaign;

  if (!campaign) {
    return null;
  }

  return (
    <section
      aria-label="Active store-wide promotional campaign"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#075E46]/30 bg-[#075E46] px-4 py-3 text-white"
    >
      <div className="flex items-start gap-2.5">
        <Sparkles aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#B7E4C7]" />
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">{campaign.name}</p>
            <span className="rounded bg-white px-2 py-0.5 text-xs font-bold text-[#075E46]">
              {campaign.badgeText}
            </span>
          </div>
          <p className="text-xs text-white/90">
            {campaign.bannerText ??
              campaign.description ??
              'Applied automatically at checkout on eligible items.'}
          </p>
        </div>
      </div>
      <p className="qc-tabular text-xs text-white/85">
        Ends {new Date(campaign.endDate).toLocaleDateString()}
      </p>
    </section>
  );
}
