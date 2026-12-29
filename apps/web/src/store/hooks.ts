'use client';

import { useDispatch, useSelector } from 'react-redux';
import { createSelector } from '@reduxjs/toolkit';
import type { AppDispatch, RootState } from './index';
import { computeTotalCartUnits } from './cart-logic';

export const useAppDispatch = useDispatch.withTypes<AppDispatch>();
export const useAppSelector = useSelector.withTypes<RootState>();

export const selectCartState = (state: RootState) => state.cart;
export const selectCartItems = (state: RootState) => state.cart.items;
export const selectCartHydrated = (state: RootState) => state.cart.hydrated;
export const selectCartNotice = (state: RootState) => state.cart.notice;
export const selectCartMergePrompt = (state: RootState) => state.cart.mergePrompt;

export const selectTotalCartUnits = createSelector([selectCartItems], (items) =>
  computeTotalCartUnits(items),
);

export const selectCartQuantityByProductId = (productId: string) =>
  createSelector(
    [selectCartItems],
    (items) => items.find((item) => item.productId === productId)?.quantity ?? 0,
  );
