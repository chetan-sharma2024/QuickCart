import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import type { CartItemDisplaySnapshot, CartLineItem, CartNamespace } from '@quickcart/contracts';
import {
  INITIAL_CART_SLICE_STATE,
  applyAddOrIncrementItem,
  applyClearDiscardGuestMergeState,
  applyConfirmMergeState,
  applyDecrementItem,
  applyDismissMergePromptState,
  applyHydrateNamespaceCart,
  applyRefreshSnapshots,
  applyRemoveItem,
  applyReopenMergePromptState,
  applySetItemQuantity,
  applySubtractPurchasedItems,
  type CartMergePromptState,
  type CartNotice,
  type CartSliceState,
  type GuestMergePlan,
} from './cart-logic';

export type { CartMergePromptState, CartNotice, CartSliceState };

export const cartSlice = createSlice({
  name: 'cart',
  initialState: INITIAL_CART_SLICE_STATE,
  reducers: {
    hydrateNamespaceCart(
      state,
      action: PayloadAction<{
        namespace: CartNamespace;
        userId: string | null;
        items: CartLineItem[];
        storageStatus: 'ok' | 'corrupted_reset' | 'memory_fallback';
        pendingMergePlan: GuestMergePlan | null;
        openMergeDialog: boolean;
      }>,
    ) {
      return applyHydrateNamespaceCart(state, action.payload);
    },

    addItem(
      state,
      action: PayloadAction<{
        productId: string;
        delta?: number;
        snapshot?: CartItemDisplaySnapshot;
      }>,
    ) {
      const result = applyAddOrIncrementItem(state.items, action.payload);
      state.items = result.items;
      if (result.notice) {
        state.notice = result.notice;
      } else if (result.changed) {
        state.notice = null;
      }
    },

    decrementItem(state, action: PayloadAction<{ productId: string }>) {
      const result = applyDecrementItem(state.items, action.payload.productId);
      state.items = result.items;
      if (result.notice) {
        state.notice = result.notice;
      } else if (result.changed) {
        state.notice = null;
      }
    },

    setItemQuantity(
      state,
      action: PayloadAction<{
        productId: string;
        quantity: number;
        snapshot?: CartItemDisplaySnapshot;
      }>,
    ) {
      const result = applySetItemQuantity(
        state.items,
        action.payload.productId,
        action.payload.quantity,
        action.payload.snapshot,
      );
      state.items = result.items;
      if (result.notice) {
        state.notice = result.notice;
      } else if (result.changed) {
        state.notice = null;
      }
    },

    removeItem(state, action: PayloadAction<{ productId: string }>) {
      const result = applyRemoveItem(state.items, action.payload.productId);
      state.items = result.items;
      state.notice = null;
    },

    clearCart(state) {
      state.items = [];
      state.notice = null;
    },

    subtractPurchasedItems(
      state,
      action: PayloadAction<ReadonlyArray<{ productId: string; quantity: number }>>,
    ) {
      const result = applySubtractPurchasedItems(state.items, action.payload);
      if (result.changed) {
        state.items = result.items;
        state.notice = null;
      }
    },

    refreshSnapshots(state, action: PayloadAction<Record<string, CartItemDisplaySnapshot>>) {
      state.items = applyRefreshSnapshots(state.items, action.payload);
    },

    confirmMerge(state, action: PayloadAction<{ mode: 'combine' | 'replace_with_guest' }>) {
      return applyConfirmMergeState(state, action.payload.mode);
    },

    dismissMergePrompt(state) {
      return applyDismissMergePromptState(state);
    },

    reopenMergePrompt(state) {
      return applyReopenMergePromptState(state);
    },

    clearDiscardGuestMerge(state) {
      return applyClearDiscardGuestMergeState(state);
    },

    clearNotice(state) {
      state.notice = null;
    },
  },
});

export const {
  hydrateNamespaceCart,
  addItem,
  decrementItem,
  setItemQuantity,
  removeItem,
  clearCart,
  subtractPurchasedItems,
  refreshSnapshots,
  confirmMerge,
  dismissMergePrompt,
  reopenMergePrompt,
  clearDiscardGuestMerge,
  clearNotice,
} = cartSlice.actions;

export const cartReducer = cartSlice.reducer;
