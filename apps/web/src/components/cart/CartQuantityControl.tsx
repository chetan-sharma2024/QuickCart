'use client';

import { Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { PROPOSED_CART_MAX_UNITS_PER_LINE, type PublicProductDto } from '@quickcart/contracts';
import { toCartDisplaySnapshot } from '@/store/cart-logic';
import { addItem, decrementItem } from '@/store/cart-slice';
import {
  selectCartHydrated,
  selectCartQuantityByProductId,
  useAppDispatch,
  useAppSelector,
} from '@/store/hooks';

interface CartQuantityControlProps {
  product: PublicProductDto;
  variant?: 'compact' | 'detail';
}

export function CartQuantityControl({ product, variant = 'compact' }: CartQuantityControlProps) {
  const dispatch = useAppDispatch();
  const hydrated = useAppSelector(selectCartHydrated);
  const rawQuantity = useAppSelector(selectCartQuantityByProductId(product.id));
  const quantity = hydrated ? rawQuantity : 0;

  if (!product.inStock) {
    return (
      <button
        type="button"
        disabled
        aria-label={`${product.name} is currently out of stock`}
        className={`inline-flex min-h-[44px] cursor-not-allowed items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] font-semibold text-[#667D77] ${
          variant === 'detail' ? 'w-full px-5 text-sm sm:w-auto' : 'px-3 text-xs'
        }`}
      >
        {variant === 'detail' ? 'Currently out of stock' : 'Out of stock'}
      </button>
    );
  }

  const handleAdd = (): void => {
    dispatch(
      addItem({
        productId: product.id,
        delta: 1,
        snapshot: toCartDisplaySnapshot(product),
      }),
    );
  };

  const handleDecrement = (): void => {
    dispatch(decrementItem({ productId: product.id }));
  };

  if (quantity <= 0) {
    return (
      <button
        type="button"
        onClick={handleAdd}
        aria-label={`Add ${product.name} to cart`}
        className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-[#075E46] font-semibold text-white hover:bg-[#054936] ${
          variant === 'detail' ? 'w-full px-5 text-sm sm:w-auto' : 'px-3.5 text-sm'
        }`}
      >
        <ShoppingBag aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="whitespace-nowrap">{variant === 'detail' ? 'Add to cart' : 'Add'}</span>
      </button>
    );
  }

  const atUnitCap = quantity >= PROPOSED_CART_MAX_UNITS_PER_LINE;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label={`Cart quantity controls for ${product.name}`}
        className="inline-flex min-h-[44px] items-center overflow-hidden rounded-lg border border-[#075E46] bg-[#EBF5F0]"
      >
        <button
          type="button"
          onClick={handleDecrement}
          aria-label={
            quantity === 1
              ? `Remove ${product.name} from cart`
              : `Decrease quantity for ${product.name}`
          }
          className="inline-flex h-[42px] w-10 items-center justify-center text-[#075E46] hover:bg-[#075E46] hover:text-white"
        >
          {quantity === 1 ? (
            <Trash2 aria-hidden="true" className="h-4 w-4" />
          ) : (
            <Minus aria-hidden="true" className="h-4 w-4" />
          )}
        </button>

        <span
          aria-live="polite"
          className="qc-tabular min-w-[2.25rem] px-1.5 text-center text-sm font-semibold text-[#142B26]"
        >
          {quantity}
        </span>

        <button
          type="button"
          onClick={handleAdd}
          disabled={atUnitCap}
          aria-label={`Increase quantity for ${product.name}`}
          title={
            atUnitCap
              ? `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units per item`
              : `Add one more ${product.name}`
          }
          className="inline-flex h-[42px] w-10 items-center justify-center text-[#075E46] hover:bg-[#075E46] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>

      {variant === 'detail' ? (
        <Link
          href="/cart"
          className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          View cart
        </Link>
      ) : null}
    </div>
  );
}
