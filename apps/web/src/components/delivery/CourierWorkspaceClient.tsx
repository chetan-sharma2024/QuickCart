'use client';

import { ArrowRight, PackageCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import type {
  CourierActiveOrderDto,
  CourierAvailabilityDto,
  DeliveryOfferDto,
  PaginationMeta,
} from '@quickcart/contracts';
import { SocketConnectionBanner } from '@/components/orders/SocketConnectionBanner';
import { formatOrderStatusLabel } from '@/lib/client/store-format';
import { CourierAvailabilityToggle } from './CourierAvailabilityToggle';
import { CourierOffersView } from './CourierOffersView';

interface CourierWorkspaceClientProps {
  mode: 'home' | 'queue';
  initialAvailability: CourierAvailabilityDto;
  initialActiveOrder: CourierActiveOrderDto;
  initialOffers: DeliveryOfferDto[];
  initialOffersMeta: PaginationMeta;
}

export function CourierWorkspaceClient({
  mode,
  initialAvailability,
  initialActiveOrder,
  initialOffers,
  initialOffersMeta,
}: CourierWorkspaceClientProps) {
  const [availability, setAvailability] = useState<CourierAvailabilityDto>(initialAvailability);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">
            {mode === 'home' ? 'Courier Home · D01' : 'Delivery Offer Queue · D02'}
          </p>
          <h1 className="text-xl font-semibold text-[#142B26]">
            {mode === 'home' ? 'Courier workspace' : 'Open delivery offers'}
          </h1>
        </div>
        {mode === 'queue' ? (
          <Link
            href="/delivery"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Courier home
          </Link>
        ) : null}
      </div>

      <SocketConnectionBanner />

      <CourierAvailabilityToggle
        initialAvailability={availability}
        onUpdated={(next) => setAvailability(next)}
      />

      {initialActiveOrder.order && initialActiveOrder.assignment ? (
        <section className="rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <PackageCheck aria-hidden="true" className="h-5 w-5 shrink-0 text-[#075E46]" />
              <div>
                <h2 className="text-sm font-semibold text-[#142B26]">
                  Active trip · {initialActiveOrder.order.orderNumber}
                </h2>
                <p className="text-xs text-[#0E4E31]">
                  {formatOrderStatusLabel(initialActiveOrder.order.orderStatus)} · Attempt #
                  {initialActiveOrder.assignment.attemptNumber}
                </p>
              </div>
            </div>
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
            >
              <span>Open Active Trip</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      ) : initialActiveOrder.custodyResolutionPending ? (
        <section className="rounded-xl border border-[#F2D3A4] bg-[#FFFBEB] p-4 text-xs text-[#7A4300]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-semibold">
              Custody resolution pending for your previous failed delivery attempt.
            </p>
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[#F2D3A4] bg-white px-3 font-semibold text-[#7A4300]"
            >
              View status
            </Link>
          </div>
        </section>
      ) : null}

      <CourierOffersView
        availability={availability}
        initialOffers={initialOffers}
        initialMeta={initialOffersMeta}
        compact={mode === 'home'}
      />

      {mode === 'home' ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <PackageCheck aria-hidden="true" className="h-5 w-5 shrink-0 text-[#075E46]" />
              <div>
                <h2 className="text-sm font-semibold text-[#142B26]">Active trip &amp; handover</h2>
                <p className="text-xs text-[#3C5750]">
                  Single active trip lock keeps customer details scoped strictly to your claimed
                  order.
                </p>
              </div>
            </div>
            <Link
              href="/delivery/active"
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#D8E4DE] px-3 text-xs font-semibold text-[#075E46] hover:border-[#075E46]"
            >
              <span>Open</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}
