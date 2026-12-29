import {
  CheckoutInputSchema,
  CheckoutQuoteSchema,
  IdempotencyKeySchema,
  ObjectIdSchema,
  type CheckoutInput,
  type CheckoutQuoteDto,
  type DeliveryAddress,
  type GeoPoint,
  type PaymentMethod,
} from '@quickcart/contracts';

const CHECKOUT_DRAFT_STORAGE_PREFIX = 'quickcart:checkout:draft:v1';

export interface PendingOrderSubmissionState {
  quoteFingerprint: string;
  idempotencyKey: string;
  quote: CheckoutQuoteDto;
  createdAtIso: string;
}

export interface CheckoutClientDraft {
  userId: string;
  deliveryAddress: DeliveryAddress;
  deliveryLocation?: GeoPoint;
  contactPhone: string;
  paymentMethod: PaymentMethod;
  pendingSubmission?: PendingOrderSubmissionState;
  updatedAtIso: string;
}

function resolveDraftStorageKey(userId: string): string | null {
  const parsed = ObjectIdSchema.safeParse(userId);
  return parsed.success ? `${CHECKOUT_DRAFT_STORAGE_PREFIX}:${parsed.data}` : null;
}

export function createClientIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `qc-ord-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `qc-ord-${hex}`;
}

export function buildCheckoutDraftSummaryKey(input: CheckoutInput): string {
  const sortedItems = [...input.items]
    .sort((a, b) => a.productId.localeCompare(b.productId))
    .map((i) => `${i.productId}:${i.quantity}`)
    .join('|');
  return JSON.stringify({
    items: sortedItems,
    deliveryAddress: input.deliveryAddress,
    deliveryLocation: input.deliveryLocation.coordinates,
    contactPhone: input.contactPhone.trim(),
    paymentMethod: input.paymentMethod,
  });
}

export type DraftStorageBackend = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function getDefaultSessionStorage(): DraftStorageBackend | null {
  const host = globalThis as { sessionStorage?: DraftStorageBackend };
  return host.sessionStorage ?? null;
}

export function readCheckoutClientDraft(
  userId: string,
  storage: DraftStorageBackend | null = getDefaultSessionStorage(),
): CheckoutClientDraft | null {
  if (!storage) {
    return null;
  }
  const key = resolveDraftStorageKey(userId);
  if (!key) {
    return null;
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<CheckoutClientDraft>;
    if (!parsed || typeof parsed !== 'object' || parsed.userId !== userId) {
      return null;
    }

    // Validate address + optional location + optional pending quote carefully
    const candidateCheck = CheckoutInputSchema.safeParse({
      items: [{ productId: '000000000000000000000001', quantity: 1 }],
      deliveryAddress: parsed.deliveryAddress,
      deliveryLocation: parsed.deliveryLocation ?? {
        type: 'Point',
        coordinates: [77.5946, 12.9716],
      },
      contactPhone: parsed.contactPhone,
      paymentMethod: parsed.paymentMethod ?? 'cod',
    });
    if (!candidateCheck.success) {
      return null;
    }

    let validPending: PendingOrderSubmissionState | undefined;
    if (parsed.pendingSubmission) {
      const parsedQuote = CheckoutQuoteSchema.safeParse(parsed.pendingSubmission.quote);
      const parsedKey = IdempotencyKeySchema.safeParse(parsed.pendingSubmission.idempotencyKey);
      if (
        parsedQuote.success &&
        parsedKey.success &&
        parsed.pendingSubmission.quoteFingerprint === parsedQuote.data.quoteFingerprint
      ) {
        validPending = {
          quoteFingerprint: parsed.pendingSubmission.quoteFingerprint,
          idempotencyKey: parsedKey.data,
          quote: parsedQuote.data,
          createdAtIso: parsed.pendingSubmission.createdAtIso ?? new Date().toISOString(),
        };
      }
    }

    return {
      userId,
      deliveryAddress: candidateCheck.data.deliveryAddress,
      ...(parsed.deliveryLocation
        ? { deliveryLocation: candidateCheck.data.deliveryLocation }
        : {}),
      contactPhone: candidateCheck.data.contactPhone,
      paymentMethod: candidateCheck.data.paymentMethod,
      ...(validPending ? { pendingSubmission: validPending } : {}),
      updatedAtIso:
        typeof parsed.updatedAtIso === 'string' ? parsed.updatedAtIso : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeCheckoutClientDraft(
  draft: CheckoutClientDraft,
  storage: DraftStorageBackend | null = getDefaultSessionStorage(),
): void {
  if (!storage) {
    return;
  }
  const key = resolveDraftStorageKey(draft.userId);
  if (!key) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(draft));
  } catch {
    // Ignore storage errors cleanly
  }
}

/**
 * Ensures one stable `Idempotency-Key` is bound to an accepted `CheckoutQuoteDto` across
 * retries, double-clicks, or page reloads, regenerating a new key only when the quote changes.
 */
export function ensureStableIdempotencyKeyForQuote(
  userId: string,
  quote: CheckoutQuoteDto,
  storage: DraftStorageBackend | null = getDefaultSessionStorage(),
): PendingOrderSubmissionState {
  const existingDraft = readCheckoutClientDraft(userId, storage);
  if (
    existingDraft?.pendingSubmission &&
    existingDraft.pendingSubmission.quoteFingerprint === quote.quoteFingerprint
  ) {
    return existingDraft.pendingSubmission;
  }

  const nextPending: PendingOrderSubmissionState = {
    quoteFingerprint: quote.quoteFingerprint,
    idempotencyKey: createClientIdempotencyKey(),
    quote,
    createdAtIso: new Date().toISOString(),
  };

  writeCheckoutClientDraft(
    {
      userId,
      deliveryAddress: quote.deliveryAddress,
      deliveryLocation: quote.deliveryLocation,
      contactPhone: quote.contactPhone,
      paymentMethod: quote.paymentMethod,
      pendingSubmission: nextPending,
      updatedAtIso: new Date().toISOString(),
    },
    storage,
  );

  return nextPending;
}

export function clearPendingOrderSubmission(
  userId: string,
  storage: DraftStorageBackend | null = getDefaultSessionStorage(),
): void {
  const existing = readCheckoutClientDraft(userId, storage);
  if (!existing) {
    return;
  }
  const { pendingSubmission: _removed, ...rest } = existing;
  writeCheckoutClientDraft(
    {
      ...rest,
      updatedAtIso: new Date().toISOString(),
    },
    storage,
  );
}
