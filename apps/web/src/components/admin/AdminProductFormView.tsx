'use client';

import { AlertTriangle, ArrowLeft, CheckCircle2, Package, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { AdminCategoryDto, AdminProductDto, MediaUploadResponse } from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { MediaImageUploader } from '@/components/media/MediaImageUploader';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';
import {
  formatMinorMoney,
  minorToMajorInputString,
  parseMajorInputToMinor,
} from '@/lib/client/store-format';
import type { MediaUploadPolicy } from '@/lib/server/catalog-loaders';

interface AdminProductFormViewProps {
  mode: 'create' | 'edit';
  initialProduct?: AdminProductDto;
  categories: AdminCategoryDto[];
  currency: string;
  uploadPolicy: MediaUploadPolicy;
}

function generateClientIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `qc-prod-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const randHex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `qc-prod-${Date.now()}-${randHex}`;
}

export function AdminProductFormView({
  mode,
  initialProduct,
  categories,
  currency,
  uploadPolicy,
}: AdminProductFormViewProps) {
  const router = useRouter();
  const activeCategories = useMemo(() => categories.filter((cat) => cat.isActive), [categories]);

  const [product, setProduct] = useState<AdminProductDto | undefined>(initialProduct);

  const [sku, setSku] = useState(initialProduct?.sku ?? '');
  const [name, setName] = useState(initialProduct?.name ?? '');
  const [description, setDescription] = useState(initialProduct?.description ?? '');
  const [categoryId, setCategoryId] = useState(
    initialProduct?.categoryId ?? activeCategories[0]?.id ?? '',
  );
  const [unit, setUnit] = useState(initialProduct?.unit ?? '');
  const [priceMajor, setPriceMajor] = useState(
    initialProduct ? minorToMajorInputString(initialProduct.priceMinor) : '',
  );
  const [initialOnHand, setInitialOnHand] = useState('0');
  const [lowStockThreshold, setLowStockThreshold] = useState(
    String(initialProduct?.lowStockThreshold ?? 5),
  );
  const [isActive, setIsActive] = useState(initialProduct?.isActive ?? true);
  const [isSellable, setIsSellable] = useState(initialProduct?.isSellable ?? true);

  const [pendingUpload, setPendingUpload] = useState<MediaUploadResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    code?: string;
    correlationId?: string;
  } | null>(null);

  const createAttemptRef = useRef<{ signature: string; key: string } | null>(null);

  const handleRefreshLatest = async (): Promise<void> => {
    if (!product) {
      return;
    }
    setRefreshing(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminProductDto>(`/api/admin/products/${product.id}`);
      setProduct(res.data);
      setSaveMessage(
        `Loaded latest server state (version ${res.data.version}). Your unsaved form inputs remain ready to save.`,
      );
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (saving) {
      return;
    }

    setErrorState(null);
    setSaveMessage(null);

    if (mode === 'create' && sku.trim().length === 0) {
      setErrorState({ message: 'SKU is required when creating a product.' });
      return;
    }

    if (name.trim().length < 2) {
      setErrorState({ message: 'Product name must be at least 2 characters.' });
      return;
    }

    if (!categoryId) {
      setErrorState({ message: 'Select an active category for this product.' });
      return;
    }

    if (unit.trim().length === 0) {
      setErrorState({ message: 'Pack unit is required (for example "1 kg" or "500 ml").' });
      return;
    }

    const priceMinor = parseMajorInputToMinor(priceMajor);
    if (priceMinor === null || priceMinor < 1) {
      setErrorState({
        message: `Enter a positive unit price in ${currency} (for example "85.50").`,
      });
      return;
    }

    const parsedThreshold = Number.parseInt(lowStockThreshold.trim(), 10);
    if (!Number.isSafeInteger(parsedThreshold) || parsedThreshold < 0) {
      setErrorState({ message: 'Low-stock threshold must be a non-negative integer.' });
      return;
    }

    if (mode === 'create') {
      const parsedOpeningStock = Number.parseInt(initialOnHand.trim(), 10);
      if (!Number.isSafeInteger(parsedOpeningStock) || parsedOpeningStock < 0) {
        setErrorState({ message: 'Opening stock must be a non-negative whole integer.' });
        return;
      }

      if (!pendingUpload) {
        setErrorState({
          message: 'Upload a verified product image before saving this grocery item.',
        });
        return;
      }

      const payload = {
        sku: sku.trim(),
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        categoryId,
        unit: unit.trim(),
        priceMinor,
        initialOnHand: parsedOpeningStock,
        lowStockThreshold: parsedThreshold,
        isActive,
        isSellable,
        imageUploadRef: pendingUpload.uploadRef,
      };

      const signature = JSON.stringify(payload);
      if (!createAttemptRef.current || createAttemptRef.current.signature !== signature) {
        createAttemptRef.current = {
          signature,
          key: generateClientIdempotencyKey(),
        };
      }

      setSaving(true);
      try {
        const res = await apiFetch<AdminProductDto>('/api/admin/products', {
          method: 'POST',
          headers: {
            'Idempotency-Key': createAttemptRef.current.key,
          },
          body: payload,
        });

        createAttemptRef.current = null;
        router.push(`/admin/products/${res.data.id}/edit?created=1`);
        router.refresh();
      } catch (error: unknown) {
        if (error instanceof ApiRequestError) {
          if (error.status === 401) {
            clearClientSensitiveState();
            router.push('/login?reason=session_expired');
            return;
          }
          setErrorState({
            message: error.message,
            code: error.code,
            ...(error.correlationId ? { correlationId: error.correlationId } : {}),
          });
        } else {
          setErrorState({ message: 'Unable to create product right now.' });
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    // Edit mode
    if (!product) {
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<AdminProductDto>(`/api/admin/products/${product.id}`, {
        method: 'PATCH',
        body: {
          name: name.trim(),
          description: description.trim() ? description.trim() : null,
          categoryId,
          unit: unit.trim(),
          priceMinor,
          lowStockThreshold: parsedThreshold,
          isActive,
          isSellable,
          ...(pendingUpload ? { imageUploadRef: pendingUpload.uploadRef } : {}),
          expectedVersion: product.version,
        },
      });

      setProduct(res.data);
      setName(res.data.name);
      setDescription(res.data.description ?? '');
      setCategoryId(res.data.categoryId);
      setUnit(res.data.unit);
      setPriceMajor(minorToMajorInputString(res.data.priceMinor));
      setLowStockThreshold(String(res.data.lowStockThreshold));
      setIsActive(res.data.isActive);
      setIsSellable(res.data.isSellable);
      setPendingUpload(null);
      setSaveMessage(`Product "${res.data.name}" saved (version ${res.data.version}).`);
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        setErrorState({
          message: error.message,
          code: error.code,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to save product changes right now.' });
      }
    } finally {
      setSaving(false);
    }
  };

  const categoryChoices = useMemo(() => {
    if (!product) {
      return activeCategories;
    }
    const hasCurrent = activeCategories.some((cat) => cat.id === product.categoryId);
    if (hasCurrent) {
      return categories;
    }
    return categories;
  }, [activeCategories, categories, product]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/admin/products"
            className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-semibold text-[#075E46] hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to products</span>
          </Link>
          <p className="text-xs font-medium text-[#3C5750]">
            {mode === 'create' ? 'New catalog SKU (M06)' : 'Edit catalog SKU (M06)'}
          </p>
          <h1 className="text-2xl font-semibold text-[#142B26]">
            {mode === 'create' ? 'Add grocery product' : (product?.name ?? 'Edit grocery product')}
          </h1>
        </div>

        {mode === 'edit' && product ? (
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/admin/inventory/adjustments?productId=${encodeURIComponent(product.id)}`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-[#EBF5F0] px-4 text-sm font-semibold text-[#075E46] hover:bg-[#075E46] hover:text-white"
            >
              Adjust stock
            </Link>
            <Link
              href={`/admin/inventory/history?productId=${encodeURIComponent(product.id)}`}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Stock history
            </Link>
          </div>
        ) : null}
      </div>

      {activeCategories.length === 0 && mode === 'create' ? (
        <div
          role="note"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3 text-sm text-[#7C4100]"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-[#8A4A00]" />
            <span>Create an active category before adding a product SKU.</span>
          </div>
          <Link
            href="/admin/categories"
            className="inline-flex min-h-[36px] items-center rounded-lg border border-[#D8B48A] bg-white px-3 text-xs font-semibold text-[#7C4100]"
          >
            Go to categories
          </Link>
        </div>
      ) : null}

      {saveMessage ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
          <span>{saveMessage}</span>
        </div>
      ) : null}

      {errorState ? (
        <div className="space-y-3">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          {errorState.code === 'VERSION_CONFLICT' && product ? (
            <button
              type="button"
              onClick={() => void handleRefreshLatest()}
              disabled={refreshing}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              <span>
                {refreshing ? 'Refreshing...' : 'Refresh latest server version (keep my draft)'}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={(event) => void handleSubmit(event)} noValidate className="space-y-6">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <h2 className="text-lg font-semibold text-[#142B26]">Catalog details</h2>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="prod-sku" className="block text-sm font-medium text-[#142B26]">
                  SKU{' '}
                  {mode === 'create' ? (
                    <span className="text-xs text-[#B42318]">(Required)</span>
                  ) : null}
                </label>
                <input
                  id="prod-sku"
                  type="text"
                  value={sku}
                  onChange={(event) => setSku(event.target.value)}
                  readOnly={mode === 'edit'}
                  disabled={saving || mode === 'edit'}
                  placeholder="QC-FRT-001"
                  className={`min-h-[44px] w-full rounded-lg border border-[#D8E4DE] px-3 font-mono text-sm focus:border-[#075E46] ${
                    mode === 'edit' ? 'bg-[#F7FAF8] text-[#3C5750]' : 'bg-white text-[#142B26]'
                  }`}
                />
                <p className="text-xs text-[#3C5750]">
                  {mode === 'edit'
                    ? 'SKU is locked after creation to protect movement audits and order references.'
                    : 'Trimmed and uppercased automatically on save.'}
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="prod-cat-select"
                  className="block text-sm font-medium text-[#142B26]"
                >
                  Category <span className="text-xs text-[#B42318]">(Required)</span>
                </label>
                <select
                  id="prod-cat-select"
                  value={categoryId}
                  onChange={(event) => setCategoryId(event.target.value)}
                  disabled={saving}
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                >
                  <option value="">Select category</option>
                  {categoryChoices.map((cat) => (
                    <option key={cat.id} value={cat.id} disabled={!cat.isActive && isActive}>
                      {cat.name}
                      {cat.isActive ? '' : ' (Inactive — reactivate before assigning active items)'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="prod-name" className="block text-sm font-medium text-[#142B26]">
                Product name <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <input
                id="prod-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={saving}
                placeholder="Fresh Shimla Apples"
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="prod-desc" className="block text-sm font-medium text-[#142B26]">
                Description (optional)
              </label>
              <textarea
                id="prod-desc"
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={saving}
                placeholder="Crisp whole-unit fruit pack."
                className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] focus:border-[#075E46]"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="prod-unit" className="block text-sm font-medium text-[#142B26]">
                  Pack unit <span className="text-xs text-[#B42318]">(Required)</span>
                </label>
                <input
                  id="prod-unit"
                  type="text"
                  value={unit}
                  onChange={(event) => setUnit(event.target.value)}
                  disabled={saving}
                  placeholder="500 g pack"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="prod-price" className="block text-sm font-medium text-[#142B26]">
                  Unit price ({currency}) <span className="text-xs text-[#B42318]">(Required)</span>
                </label>
                <input
                  id="prod-price"
                  type="text"
                  inputMode="decimal"
                  value={priceMajor}
                  onChange={(event) => setPriceMajor(event.target.value)}
                  disabled={saving}
                  placeholder="120.00"
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
                {parseMajorInputToMinor(priceMajor) !== null ? (
                  <p className="qc-tabular text-xs text-[#3C5750]">
                    Stored exactly as {parseMajorInputToMinor(priceMajor)} minor units (
                    {formatMinorMoney(parseMajorInputToMinor(priceMajor) ?? 0, currency)})
                  </p>
                ) : null}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {mode === 'create' ? (
                <div className="space-y-1.5">
                  <label
                    htmlFor="prod-open-stock"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Opening on-hand stock
                  </label>
                  <input
                    id="prod-open-stock"
                    type="number"
                    min={0}
                    step={1}
                    value={initialOnHand}
                    onChange={(event) => setInitialOnHand(event.target.value)}
                    disabled={saving}
                    className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                  <p className="text-xs text-[#3C5750]">
                    Non-zero opening stock records a <code className="font-mono">Receipt</code>{' '}
                    movement atomically.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-semibold text-[#142B26]">
                    <Package aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                    <span>Live stock summary (read-only here)</span>
                  </div>
                  <p className="qc-tabular text-[#3C5750]">
                    On-hand: <strong className="text-[#142B26]">{product?.onHand ?? 0}</strong> ·
                    Reserved: <strong className="text-[#142B26]">{product?.reserved ?? 0}</strong> ·
                    Available: <strong className="text-[#142B26]">{product?.available ?? 0}</strong>
                  </p>
                  {product ? (
                    <Link
                      href={`/admin/inventory/adjustments?productId=${encodeURIComponent(product.id)}`}
                      className="inline-block font-semibold text-[#075E46] hover:underline"
                    >
                      Adjust on-hand quantity via Inventory Ledger →
                    </Link>
                  ) : null}
                </div>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="prod-threshold"
                  className="block text-sm font-medium text-[#142B26]"
                >
                  Low-stock alert threshold
                </label>
                <input
                  id="prod-threshold"
                  type="number"
                  min={0}
                  step={1}
                  value={lowStockThreshold}
                  onChange={(event) => setLowStockThreshold(event.target.value)}
                  disabled={saving}
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>
            </div>

            <div className="grid gap-3 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-4 sm:grid-cols-2">
              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(event) => setIsActive(event.target.checked)}
                  disabled={saving}
                  className="mt-1 h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
                />
                <span>
                  <span className="block font-semibold text-[#142B26]">Catalog active</span>
                  <span className="text-xs text-[#3C5750]">
                    Uncheck to archive without deleting historical order data.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                <input
                  type="checkbox"
                  checked={isSellable}
                  onChange={(event) => setIsSellable(event.target.checked)}
                  disabled={saving}
                  className="mt-1 h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
                />
                <span>
                  <span className="block font-semibold text-[#142B26]">Sellable</span>
                  <span className="text-xs text-[#3C5750]">
                    Both Active and Sellable must be enabled for public visibility.
                  </span>
                </span>
              </label>
            </div>
          </section>

          <section className="space-y-4">
            <MediaImageUploader
              purpose="product"
              label={
                mode === 'create' ? 'Product photo (Required)' : 'Product photo (Replace optional)'
              }
              entityName={name || product?.name || 'Grocery SKU'}
              policy={uploadPolicy}
              committedImageUrl={product?.imageUrl ?? null}
              pendingUpload={pendingUpload}
              disabled={saving}
              onUploaded={(uploaded) => setPendingUpload(uploaded)}
              onClearPending={() => setPendingUpload(null)}
            />

            <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
              {mode === 'edit' && product ? (
                <p className="qc-tabular mb-3 text-xs text-[#3C5750]">
                  Current optimistic version: <strong>{product.version}</strong>
                </p>
              ) : null}

              <button
                type="submit"
                disabled={saving || (mode === 'create' && activeCategories.length === 0)}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving
                  ? 'Saving product...'
                  : mode === 'create'
                    ? 'Create product'
                    : 'Save product changes'}
              </button>
            </div>
          </section>
        </div>
      </form>
    </div>
  );
}
