'use client';

import { CheckCircle2, Clock } from 'lucide-react';
import Link from 'next/link';
import type { PublicProductDto } from '@quickcart/contracts';
import { CartQuantityControl } from '@/components/cart/CartQuantityControl';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { formatMinorMoney } from '@/lib/client/store-format';

interface PublicProductCardProps {
  product: PublicProductDto;
  currency: string;
  headingLevel?: 'h2' | 'h3';
}

export function PublicProductCard({
  product,
  currency,
  headingLevel = 'h2',
}: PublicProductCardProps) {
  const HeadingTag = headingLevel;
  const effectivePrice = product.effectivePriceMinor ?? product.priceMinor;
  const hasDiscount = effectivePrice < product.priceMinor;

  return (
    <article className="flex flex-col justify-between rounded-xl border border-[#D8E4DE] bg-white p-3.5 transition-transform duration-150 hover:-translate-y-0.5">
      <div className="space-y-3">
        <div className="relative">
          <Link
            href={`/products/${product.id}`}
            className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <ProductMediaImage src={product.imageUrl} alt={product.name} sku={product.sku} />
          </Link>
          {hasDiscount && product.discountBadge ? (
            <span className="absolute left-2 top-2 rounded bg-[#075E46] px-2 py-0.5 text-[11px] font-bold tracking-wide text-white shadow-xs">
              {product.discountBadge}
            </span>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-[#3C5750]">
            <span className="truncate">{product.categoryName}</span>
            <span className="qc-tabular shrink-0 font-medium">{product.unit}</span>
          </div>

          <HeadingTag className="text-base font-semibold leading-snug text-[#142B26]">
            <Link href={`/products/${product.id}`} className="hover:text-[#075E46] hover:underline">
              {product.name}
            </Link>
          </HeadingTag>

          {product.inStock ? (
            <p className="inline-flex items-center gap-1 text-xs font-semibold text-[#16794B]">
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>In stock</span>
            </p>
          ) : (
            <p className="inline-flex items-center gap-1 text-xs font-semibold text-[#8A4A00]">
              <Clock aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Out of stock</span>
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#D8E4DE]/70 pt-3">
        <div className="flex flex-col leading-tight">
          <span className="qc-tabular text-base font-semibold text-[#142B26]">
            {formatMinorMoney(effectivePrice, product.currency || currency)}
          </span>
          {hasDiscount ? (
            <span className="qc-tabular text-xs text-[#3C5750] line-through">
              {formatMinorMoney(product.priceMinor, product.currency || currency)}
            </span>
          ) : null}
        </div>
        <CartQuantityControl product={product} variant="compact" />
      </div>
    </article>
  );
}
