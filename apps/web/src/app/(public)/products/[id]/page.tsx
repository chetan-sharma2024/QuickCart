import { ArrowLeft, CheckCircle2, Clock } from 'lucide-react';
import Link from 'next/link';
import { ProductDetailPurchaseModule } from '@/components/catalog/ProductDetailPurchaseModule';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { formatMinorMoney } from '@/lib/client/store-format';
import { loadPublicProductDetailSafe } from '@/lib/server/catalog-loaders';

export const dynamic = 'force-dynamic';

interface ProductDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function ProductDetailPage({ params }: ProductDetailPageProps) {
  const { id } = await params;
  const loaded = await loadPublicProductDetailSafe(id);

  if (loaded.kind === 'not_found') {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-6">
          <h1 className="text-2xl font-semibold text-[#142B26]">Item unavailable</h1>
          <p className="mt-2 text-sm text-[#3C5750]">
            This grocery item is unavailable, archived, or currently paused from public sale.
          </p>
          <div className="mt-4">
            <Link
              href="/products"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <ArrowLeft aria-hidden="true" className="h-4 w-4" />
              <span>Return to catalog</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (loaded.kind === 'unavailable') {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-[#F3C5C1] bg-white p-6">
          <h1 className="text-2xl font-semibold text-[#142B26]">Product temporarily unavailable</h1>
          <p className="mt-2 text-sm text-[#7A1B14]">
            Live product details could not be loaded right now. Try refreshing in a moment.
          </p>
          <div className="mt-4">
            <Link
              href="/products"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
            >
              <ArrowLeft aria-hidden="true" className="h-4 w-4" />
              <span>Back to catalog</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { product, currency } = loaded;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/products"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-sm font-semibold text-[#075E46] hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          <span>Back to catalog</span>
        </Link>
      </div>

      <article className="grid gap-6 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6 md:grid-cols-2">
        <div className="max-w-md">
          <ProductMediaImage src={product.imageUrl} alt={product.name} sku={product.sku} />
        </div>

        <div className="flex flex-col justify-between space-y-5">
          <div className="space-y-3">
            <Link
              href={`/products?category=${encodeURIComponent(product.categorySlug)}`}
              className="inline-block text-xs font-semibold uppercase tracking-wide text-[#075E46] hover:underline"
            >
              {product.categoryName}
            </Link>

            <h1 className="text-2xl font-semibold text-[#142B26] sm:text-[28px] sm:leading-[36px]">
              {product.name}
            </h1>

            <p className="qc-tabular text-sm font-medium text-[#3C5750]">
              Pack unit: {product.unit} · SKU {product.sku}
            </p>

            {product.description ? (
              <p className="text-sm leading-6 text-[#3C5750]">{product.description}</p>
            ) : null}

            <div className="flex flex-wrap items-baseline gap-2.5">
              <p className="qc-tabular text-2xl font-semibold text-[#142B26]">
                {formatMinorMoney(
                  product.effectivePriceMinor ?? product.priceMinor,
                  product.currency || currency,
                )}{' '}
                <span className="text-sm font-normal text-[#3C5750]">/ {product.unit}</span>
              </p>
              {(product.effectivePriceMinor ?? product.priceMinor) < product.priceMinor ? (
                <>
                  <span className="qc-tabular text-base text-[#3C5750] line-through">
                    {formatMinorMoney(product.priceMinor, product.currency || currency)}
                  </span>
                  {product.discountBadge ? (
                    <span className="rounded bg-[#075E46] px-2 py-0.5 text-xs font-bold text-white">
                      {product.discountBadge}
                    </span>
                  ) : null}
                </>
              ) : null}
            </div>

            {product.inStock ? (
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-1.5 text-xs font-semibold text-[#16794B]">
                <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                <span>In stock</span>
              </div>
            ) : (
              <div className="inline-flex items-center gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-1.5 text-xs font-semibold text-[#7C4100]">
                <Clock aria-hidden="true" className="h-4 w-4" />
                <span>Out of stock</span>
              </div>
            )}
          </div>

          <ProductDetailPurchaseModule product={product} currency={currency} />
        </div>
      </article>
    </div>
  );
}
