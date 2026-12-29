'use client';

import type { PublicProductDto } from '@quickcart/contracts';
import { PROPOSED_CART_MAX_UNITS_PER_LINE } from '@quickcart/contracts';
import { CartNoticeBanner } from '@/components/cart/CartNoticeBanner';
import { CartQuantityControl } from '@/components/cart/CartQuantityControl';
import { formatMinorMoney } from '@/lib/client/store-format';

interface ProductDetailPurchaseModuleProps {
  product: PublicProductDto;
  currency: string;
}

export function ProductDetailPurchaseModule({
  product,
  currency,
}: ProductDetailPurchaseModuleProps) {
  return (
    <div className="space-y-3 border-t border-[#D8E4DE] pt-4">
      <CartNoticeBanner />

      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-[#3C5750]">
        <span>
          Whole-unit price:{' '}
          <strong className="qc-tabular text-[#142B26]">
            {formatMinorMoney(
              product.effectivePriceMinor ?? product.priceMinor,
              product.currency || currency,
            )}
          </strong>{' '}
          / {product.unit}
          {(product.effectivePriceMinor ?? product.priceMinor) < product.priceMinor ? (
            <span className="qc-tabular ml-1.5 text-[#3C5750] line-through">
              {formatMinorMoney(product.priceMinor, product.currency || currency)}
            </span>
          ) : null}
        </span>
        <span className="qc-tabular">Max {PROPOSED_CART_MAX_UNITS_PER_LINE} units per item</span>
      </div>

      <CartQuantityControl product={product} variant="detail" />
    </div>
  );
}
