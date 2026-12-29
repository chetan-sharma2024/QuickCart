import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  MapPin,
  ShieldCheck,
  ShoppingBag,
} from 'lucide-react';
import Link from 'next/link';
import { CartNoticeBanner } from '@/components/cart/CartNoticeBanner';
import { ActiveCampaignBanner } from '@/components/catalog/ActiveCampaignBanner';
import { PublicProductCard } from '@/components/catalog/PublicProductCard';
import { formatDistanceLabel, formatMinorMoney } from '@/lib/client/store-format';
import { loadPublicCatalogHomeData } from '@/lib/server/catalog-loaders';
import { loadPublicStoreStatusSafe } from '@/lib/server/store-settings';

export const dynamic = 'force-dynamic';

export default async function StorefrontHomePage() {
  const [storeStatus, catalog] = await Promise.all([
    loadPublicStoreStatusSafe(),
    loadPublicCatalogHomeData(),
  ]);

  return (
    <div className="space-y-6">
      <CartNoticeBanner />

      <ActiveCampaignBanner />

      {/* Live server-derived Store Status Banner (C01) */}
      {storeStatus.kind === 'configured' && storeStatus.settings.isAcceptingOrders ? (
        <section
          aria-label="Store availability status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
            <div>
              <p className="font-semibold">{storeStatus.settings.name} · Accepting orders</p>
              <p className="qc-tabular text-xs text-[#14532D]">
                Delivery within {formatDistanceLabel(storeStatus.settings.deliveryRadiusMeters)} ·
                Minimum{' '}
                {formatMinorMoney(
                  storeStatus.settings.minimumSubtotalMinor,
                  storeStatus.settings.currency,
                )}{' '}
                · Delivery fee{' '}
                {formatMinorMoney(
                  storeStatus.settings.deliveryFeeMinor,
                  storeStatus.settings.currency,
                )}{' '}
                (free at{' '}
                {formatMinorMoney(
                  storeStatus.settings.freeDeliveryThresholdMinor,
                  storeStatus.settings.currency,
                )}
                ) · Time zone: {storeStatus.settings.timeZone}
              </p>
            </div>
          </div>
          <Link
            href="/checkout"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#16794B] bg-white px-3 text-xs font-semibold text-[#0E4E31] hover:bg-[#F7FAF8]"
          >
            <MapPin aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Check delivery pin</span>
          </Link>
        </section>
      ) : storeStatus.kind === 'configured' && !storeStatus.settings.isAcceptingOrders ? (
        <section
          aria-label="Store availability status"
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3 text-sm text-[#7C4100]"
        >
          <div className="flex items-start gap-2.5">
            <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]" />
            <div>
              <p className="font-semibold">
                {storeStatus.settings.name} · Currently not accepting orders
              </p>
              <p className="text-xs">
                {storeStatus.settings.closedReason ??
                  'Orders are currently paused or outside store hours.'}{' '}
                Catalog browsing remains open while checkout is unavailable.
              </p>
            </div>
          </div>
          <Link
            href="/checkout"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8B48A] bg-white px-3 text-xs font-semibold text-[#7C4100] hover:bg-[#FFF9F2]"
          >
            <MapPin aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Check delivery pin</span>
          </Link>
        </section>
      ) : (
        <section
          aria-label="Store availability status"
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D8E4DE] bg-white px-4 py-3 text-sm text-[#142B26]"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]" />
            <div>
              <p className="font-semibold">Store delivery setup pending</p>
              <p className="text-xs text-[#3C5750]">
                {storeStatus.kind === 'unconfigured'
                  ? 'An administrator has not finalized the store pin, delivery zone, and ordering hours yet. Storefront browsing remains active.'
                  : 'Live store status could not be loaded right now. Storefront browsing remains active.'}
              </p>
            </div>
          </div>
          <Link
            href="/checkout"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <MapPin aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
            <span>Check delivery pin</span>
          </Link>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside aria-label="Grocery categories" className="min-w-0">
          <div className="rounded-xl border border-[#D8E4DE] bg-white p-3">
            <h2 className="px-2 pb-2 text-xs font-semibold uppercase tracking-wider text-[#3C5750]">
              Categories
            </h2>
            <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
              <li className="shrink-0 lg:shrink">
                <Link
                  href="/products"
                  className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg bg-[#EBF5F0] px-3 text-sm font-semibold text-[#075E46]"
                >
                  <span className="whitespace-nowrap">All groceries</span>
                </Link>
              </li>
              {catalog.categories.map((category) => (
                <li key={category.id} className="shrink-0 lg:shrink">
                  <Link
                    href={`/products?category=${encodeURIComponent(category.slug)}`}
                    className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg px-3 text-sm font-medium text-[#142B26] hover:bg-[#F7FAF8]"
                  >
                    <span className="whitespace-nowrap">{category.name}</span>
                  </Link>
                </li>
              ))}
            </ul>
            {catalog.kind === 'ok' && catalog.categories.length === 0 ? (
              <p className="mt-2 px-2 text-xs text-[#3C5750]">
                Active grocery categories will appear here once published.
              </p>
            ) : null}
          </div>
        </aside>

        <div className="min-w-0 space-y-6">
          <section
            aria-labelledby="storefront-hero-heading"
            className="rounded-xl border border-[#D8E4DE] bg-gradient-to-br from-[#075E46] to-[#0B4A38] p-6 text-white sm:p-8"
          >
            <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
              <div className="max-w-xl space-y-3">
                <p className="text-xs font-medium text-[#CFECE0]">
                  {storeStatus.kind === 'configured'
                    ? `${storeStatus.settings.name} · ${storeStatus.settings.timeZone}`
                    : 'Hyperlocal grocery commerce'}
                </p>
                <h1
                  id="storefront-hero-heading"
                  className="text-2xl font-semibold tracking-tight text-white sm:text-[32px] sm:leading-[40px]"
                >
                  Daily essentials, packed whole-unit and delivered fast.
                </h1>
                <p className="text-sm leading-6 text-[#E2EFE9] sm:text-base">
                  Browse fresh produce, dairy, staples, and beverages with transparent unit pricing
                  and live availability.
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-3">
                <Link
                  href="/products"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                >
                  <span>Browse catalog</span>
                  <ArrowRight aria-hidden="true" className="h-4 w-4" />
                </Link>
                <Link
                  href="/checkout"
                  className="inline-flex min-h-[44px] items-center rounded-lg border border-white/30 bg-white/10 px-4 text-sm font-semibold text-white hover:bg-white/20"
                >
                  Check delivery pin
                </Link>
              </div>
            </div>
          </section>

          <section aria-labelledby="fresh-essentials-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="fresh-essentials-heading" className="text-xl font-semibold text-[#142B26]">
                  Fresh essentials
                </h2>
                <p className="text-sm text-[#3C5750]">
                  Whole-unit grocery packs synced directly from active store inventory.
                </p>
              </div>
              <Link
                href="/products"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#075E46] hover:border-[#075E46]"
              >
                <span>View all</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4" />
              </Link>
            </div>

            {catalog.kind === 'unavailable' ? (
              <div className="rounded-xl border border-[#F3C5C1] bg-white p-6 text-sm text-[#7A1B14]">
                Live grocery catalog could not be loaded right now. Please try refreshing in a
                moment.
              </div>
            ) : catalog.products.length === 0 ? (
              <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
                <h3 className="text-base font-semibold text-[#142B26]">
                  Catalog items are being stocked
                </h3>
                <p className="mt-1 text-sm text-[#3C5750]">
                  No active sellable groceries have been published yet.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
                {catalog.products.map((product) => (
                  <PublicProductCard
                    key={product.id}
                    product={product}
                    currency={catalog.currency}
                    headingLevel="h3"
                  />
                ))}
              </div>
            )}
          </section>

          <section className="grid gap-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:grid-cols-3">
            <div className="flex items-start gap-3">
              <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#075E46]" />
              <div>
                <h3 className="text-sm font-semibold text-[#142B26]">Authoritative Quotes</h3>
                <p className="mt-1 text-xs leading-5 text-[#3C5750]">
                  Server delivery radius, fees, and stock reservations verified at checkout.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#075E46]" />
              <div>
                <h3 className="text-sm font-semibold text-[#142B26]">Live Order Handover</h3>
                <p className="mt-1 text-xs leading-5 text-[#3C5750]">
                  Customer-only 6-digit OTP and assignment-scoped courier chat.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <ShoppingBag aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#075E46]" />
              <div>
                <h3 className="text-sm font-semibold text-[#142B26]">Role Workspaces Ready</h3>
                <p className="mt-1 text-xs leading-5 text-[#3C5750]">
                  Dedicated Store Admin and Delivery Partner responsive views.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
