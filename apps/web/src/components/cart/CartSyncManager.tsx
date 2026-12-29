'use client';

import { useEffect, useRef } from 'react';
import {
  buildCartStorageKey,
  resolveCartNamespace,
  type CartNamespace,
  type UserRole,
} from '@quickcart/contracts';
import {
  computeGuestCartFingerprint,
  computeGuestMergePlan,
  computeTotalCartUnits,
} from '@/store/cart-logic';
import {
  clearDiscardGuestMerge,
  confirmMerge,
  dismissMergePrompt,
  hydrateNamespaceCart,
} from '@/store/cart-slice';
import {
  clearNamespacedCartInStorage,
  readMergeReceiptForUser,
  readNamespacedCartFromStorage,
  writeMergeReceiptForUser,
  writeNamespacedCartToStorage,
} from '@/store/cart-storage';
import {
  selectCartMergePrompt,
  selectCartState,
  useAppDispatch,
  useAppSelector,
} from '@/store/hooks';
import { CartMergeDialog } from './CartMergeDialog';

interface CartSyncManagerProps {
  sessionUserId: string | null;
  sessionUserRole: UserRole | null;
}

export function CartSyncManager({ sessionUserId, sessionUserRole }: CartSyncManagerProps) {
  const dispatch = useAppDispatch();
  const cartState = useAppSelector(selectCartState);
  const mergePrompt = useAppSelector(selectCartMergePrompt);
  const lastHydratedNamespaceRef = useRef<CartNamespace | null>(null);
  const lastWrittenPayloadRef = useRef<string | null>(null);

  const targetNamespace = resolveCartNamespace(sessionUserId);

  const hydrateCurrentNamespace = (openModalIfPending: boolean): void => {
    lastHydratedNamespaceRef.current = null;
    const readResult = readNamespacedCartFromStorage(targetNamespace);

    let pendingMergePlan = null;
    if (
      targetNamespace !== 'guest' &&
      sessionUserId &&
      sessionUserRole !== 'admin' &&
      sessionUserRole !== 'delivery'
    ) {
      const guestRead = readNamespacedCartFromStorage('guest');
      if (computeTotalCartUnits(guestRead.items) > 0) {
        const guestFingerprint = computeGuestCartFingerprint(guestRead.items);
        const existingReceipt = readMergeReceiptForUser(sessionUserId);
        if (!existingReceipt || existingReceipt.guestFingerprint !== guestFingerprint) {
          pendingMergePlan = computeGuestMergePlan({
            userId: sessionUserId,
            guestItems: guestRead.items,
            customerItems: readResult.items,
          });
        }
      }
    }

    lastWrittenPayloadRef.current = JSON.stringify(readResult.items);
    lastHydratedNamespaceRef.current = targetNamespace;

    dispatch(
      hydrateNamespaceCart({
        namespace: targetNamespace,
        userId: sessionUserId,
        items: readResult.items,
        storageStatus: readResult.storageStatus,
        pendingMergePlan,
        openMergeDialog: openModalIfPending,
      }),
    );
  };

  useEffect(() => {
    hydrateCurrentNamespace(true);
    // Re-run cleanly whenever authenticated identity/namespace changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetNamespace, sessionUserId, sessionUserRole]);

  useEffect(() => {
    if (
      !cartState.hydrated ||
      !cartState.activeNamespace ||
      cartState.activeNamespace !== targetNamespace ||
      lastHydratedNamespaceRef.current !== targetNamespace
    ) {
      return;
    }

    const serialized = JSON.stringify(cartState.items);
    if (lastWrittenPayloadRef.current === serialized) {
      return;
    }

    writeNamespacedCartToStorage(cartState.activeNamespace, cartState.items);
    lastWrittenPayloadRef.current = serialized;
  }, [cartState.hydrated, cartState.activeNamespace, cartState.items, targetNamespace]);

  useEffect(() => {
    const activeStorageKey = buildCartStorageKey(targetNamespace);
    const guestStorageKey = buildCartStorageKey('guest');

    const handleStorageChange = (event: StorageEvent): void => {
      if (event.key === null || event.key === activeStorageKey || event.key === guestStorageKey) {
        hydrateCurrentNamespace(false);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetNamespace, sessionUserId, sessionUserRole]);

  const handleConfirmCombine = (): void => {
    if (!mergePrompt) {
      return;
    }
    const { userId, plan } = mergePrompt;
    writeNamespacedCartToStorage(resolveCartNamespace(userId), plan.mergedItems);
    writeMergeReceiptForUser(userId, plan.guestFingerprint);
    clearNamespacedCartInStorage('guest');
    lastWrittenPayloadRef.current = JSON.stringify(plan.mergedItems);
    dispatch(confirmMerge({ mode: 'combine' }));
  };

  const handleConfirmReplaceWithGuest = (): void => {
    if (!mergePrompt) {
      return;
    }
    const { userId, plan } = mergePrompt;
    writeNamespacedCartToStorage(resolveCartNamespace(userId), plan.guestOnlyReplacementItems);
    writeMergeReceiptForUser(userId, plan.guestFingerprint);
    clearNamespacedCartInStorage('guest');
    lastWrittenPayloadRef.current = JSON.stringify(plan.guestOnlyReplacementItems);
    dispatch(confirmMerge({ mode: 'replace_with_guest' }));
  };

  const handleDismissKeepSeparate = (): void => {
    dispatch(dismissMergePrompt());
  };

  const handleDiscardGuestCart = (): void => {
    if (!mergePrompt) {
      return;
    }
    const { userId, plan } = mergePrompt;
    writeMergeReceiptForUser(userId, plan.guestFingerprint);
    clearNamespacedCartInStorage('guest');
    dispatch(clearDiscardGuestMerge());
  };

  return mergePrompt ? (
    <CartMergeDialog
      open={mergePrompt.open}
      plan={mergePrompt.plan}
      onConfirmCombine={handleConfirmCombine}
      onConfirmReplaceWithGuest={handleConfirmReplaceWithGuest}
      onDismissKeepSeparate={handleDismissKeepSeparate}
      onDiscardGuestCart={handleDiscardGuestCart}
    />
  ) : null;
}
