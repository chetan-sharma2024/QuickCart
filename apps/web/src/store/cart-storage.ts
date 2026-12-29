import {
  CART_STORAGE_SCHEMA_VERSION,
  CartMergeReceiptSchema,
  PersistedCartPayloadSchema,
  buildCartMergeReceiptKey,
  buildCartStorageKey,
  type CartLineItem,
  type CartMergeReceipt,
  type CartNamespace,
  type PersistedCartPayload,
} from '@quickcart/contracts';

export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CartReadResult {
  items: CartLineItem[];
  storageStatus: 'ok' | 'corrupted_reset' | 'memory_fallback';
}

const inMemoryFallbackStore = new Map<string, string>();

function getBrowserLocalStorage(): StorageBackend | null {
  const host = globalThis as { localStorage?: StorageBackend };
  if (!host.localStorage) {
    return null;
  }
  try {
    const testKey = 'quickcart:cart:__probe__';
    host.localStorage.setItem(testKey, '1');
    host.localStorage.removeItem(testKey);
    return host.localStorage;
  } catch {
    return null;
  }
}

export function resetInMemoryCartFallbackForTests(): void {
  inMemoryFallbackStore.clear();
}

export function readNamespacedCartFromStorage(
  namespace: CartNamespace,
  backendOverride?: StorageBackend | null,
): CartReadResult {
  const key = buildCartStorageKey(namespace);
  const backend = backendOverride !== undefined ? backendOverride : getBrowserLocalStorage();

  if (!backend) {
    const rawMemory = inMemoryFallbackStore.get(key);
    if (!rawMemory) {
      return { items: [], storageStatus: 'memory_fallback' };
    }
    try {
      const parsedJson: unknown = JSON.parse(rawMemory);
      const parsed = PersistedCartPayloadSchema.safeParse(parsedJson);
      if (parsed.success) {
        return { items: parsed.data.items, storageStatus: 'memory_fallback' };
      }
    } catch {
      inMemoryFallbackStore.delete(key);
    }
    return { items: [], storageStatus: 'memory_fallback' };
  }

  let rawValue: string | null = null;
  let usedMemoryFallback = false;
  try {
    rawValue = backend.getItem(key);
  } catch {
    usedMemoryFallback = true;
    const memValue = inMemoryFallbackStore.get(key);
    if (!memValue) {
      return { items: [], storageStatus: 'memory_fallback' };
    }
    rawValue = memValue;
  }

  if (rawValue === null || rawValue.trim() === '') {
    return { items: [], storageStatus: usedMemoryFallback ? 'memory_fallback' : 'ok' };
  }

  try {
    const parsedJson: unknown = JSON.parse(rawValue);
    const validated = PersistedCartPayloadSchema.safeParse(parsedJson);
    if (!validated.success) {
      if (usedMemoryFallback) {
        inMemoryFallbackStore.delete(key);
        return { items: [], storageStatus: 'memory_fallback' };
      }
      try {
        backend.removeItem(key);
      } catch {
        // Ignore cleanup failure in restricted environments.
      }
      return { items: [], storageStatus: 'corrupted_reset' };
    }
    return {
      items: validated.data.items,
      storageStatus: usedMemoryFallback ? 'memory_fallback' : 'ok',
    };
  } catch {
    if (usedMemoryFallback) {
      inMemoryFallbackStore.delete(key);
      return { items: [], storageStatus: 'memory_fallback' };
    }
    try {
      backend.removeItem(key);
    } catch {
      // Ignore cleanup failure in restricted environments.
    }
    return { items: [], storageStatus: 'corrupted_reset' };
  }
}

export function writeNamespacedCartToStorage(
  namespace: CartNamespace,
  items: readonly CartLineItem[],
  backendOverride?: StorageBackend | null,
  now: Date = new Date(),
): 'ok' | 'memory_fallback' {
  const key = buildCartStorageKey(namespace);
  const backend = backendOverride !== undefined ? backendOverride : getBrowserLocalStorage();

  const payload: PersistedCartPayload = {
    version: CART_STORAGE_SCHEMA_VERSION,
    items: [...items],
    updatedAt: now.toISOString(),
  };

  const validated = PersistedCartPayloadSchema.safeParse(payload);
  if (!validated.success) {
    return backend ? 'ok' : 'memory_fallback';
  }

  const serialized = JSON.stringify(validated.data);

  if (!backend) {
    if (validated.data.items.length === 0) {
      inMemoryFallbackStore.delete(key);
    } else {
      inMemoryFallbackStore.set(key, serialized);
    }
    return 'memory_fallback';
  }

  try {
    if (validated.data.items.length === 0) {
      backend.removeItem(key);
      inMemoryFallbackStore.delete(key);
    } else {
      backend.setItem(key, serialized);
      inMemoryFallbackStore.set(key, serialized);
    }
    return 'ok';
  } catch {
    if (validated.data.items.length === 0) {
      inMemoryFallbackStore.delete(key);
    } else {
      inMemoryFallbackStore.set(key, serialized);
    }
    return 'memory_fallback';
  }
}

export function clearNamespacedCartInStorage(
  namespace: CartNamespace,
  backendOverride?: StorageBackend | null,
): void {
  const key = buildCartStorageKey(namespace);
  inMemoryFallbackStore.delete(key);
  const backend = backendOverride !== undefined ? backendOverride : getBrowserLocalStorage();
  if (!backend) {
    return;
  }
  try {
    backend.removeItem(key);
  } catch {
    // Ignore storage access failures.
  }
}

export function readMergeReceiptForUser(
  userId: string,
  backendOverride?: StorageBackend | null,
): CartMergeReceipt | null {
  const key = buildCartMergeReceiptKey(userId);
  if (!key) {
    return null;
  }
  const backend = backendOverride !== undefined ? backendOverride : getBrowserLocalStorage();
  let raw: string | null = null;
  if (backend) {
    try {
      raw = backend.getItem(key);
    } catch {
      raw = inMemoryFallbackStore.get(key) ?? null;
    }
  } else {
    raw = inMemoryFallbackStore.get(key) ?? null;
  }

  if (!raw) {
    return null;
  }

  try {
    const parsedJson: unknown = JSON.parse(raw);
    const validated = CartMergeReceiptSchema.safeParse(parsedJson);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export function writeMergeReceiptForUser(
  userId: string,
  guestFingerprint: string,
  backendOverride?: StorageBackend | null,
  now: Date = new Date(),
): void {
  const key = buildCartMergeReceiptKey(userId);
  if (!key) {
    return;
  }
  const receipt: CartMergeReceipt = {
    guestFingerprint,
    mergedAt: now.toISOString(),
  };
  const validated = CartMergeReceiptSchema.safeParse(receipt);
  if (!validated.success) {
    return;
  }
  const serialized = JSON.stringify(validated.data);
  inMemoryFallbackStore.set(key, serialized);

  const backend = backendOverride !== undefined ? backendOverride : getBrowserLocalStorage();
  if (!backend) {
    return;
  }
  try {
    backend.setItem(key, serialized);
  } catch {
    // In-memory receipt remains intact for same-tab idempotency.
  }
}
